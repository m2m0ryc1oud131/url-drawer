/**
 * @fileoverview Zero-OAuth encrypted cloud folder sync adapter.
 * Users pick any local folder synced by OneDrive, Google Drive Desktop,
 * iCloud Drive, Dropbox, or NAS. Every snapshot written to the folder is
 * encrypted client-side with AES-256-GCM before touching disk.
 */

import { bytes } from './core.js';
import { encryptVaultPayload, decryptVaultPayload, validateVaultEnvelope } from './crypto-vault.js';
import { localConfig, storeLocalConfig } from './local-backup.js';
import {
  SYNC_ARCHIVES_SUBDIR,
  inspectEncryptedArchives,
  pullEncryptedArchives,
  pushEncryptedArchives,
} from './archive-sync.js';

const STORAGE_KEY = 'cloud-sync';
const SYNC_FILE_PATTERN = /^url-drawer-sync-vault-[a-z\d_.() -]+\.json$/i;

/**
 * Returns the saved cloud sync folder handle metadata, if any.
 */
export async function cloudSyncConfig() {
  return (await localConfig(STORAGE_KEY)) || null;
}

/**
 * Opens the native directory picker to connect a synced cloud drive folder.
 */
export async function chooseCloudSyncFolder() {
  if (!window.showDirectoryPicker) {
    throw new Error('이 브라우저는 로컬 폴더 연결을 지원하지 않습니다.');
  }
  const handle = await window.showDirectoryPicker({ id: 'url-drawer-cloud-sync', mode: 'readwrite' });
  const config = { handle, name: handle.name, lastPushed: null, lastPulled: null, lastFile: null };
  await storeLocalConfig(STORAGE_KEY, config);
  return config;
}

/**
 * Checks or prompts read/write permission for the connected cloud sync folder.
 */
export async function cloudSyncPermission(config, prompt = false) {
  if (!config?.handle) throw new Error('클라우드 동기화 폴더를 먼저 연결하세요.');
  const descriptor = { mode: 'readwrite' };
  const status = prompt
    ? await config.handle.requestPermission(descriptor)
    : await config.handle.queryPermission(descriptor);
  if (status !== 'granted') {
    throw new Error('동기화 폴더 접근 권한이 필요합니다. 접근 허용을 눌러주세요.');
  }
  return config;
}

/**
 * Encrypts a sealed backup JSON string with AES-256-GCM and writes a new
 * versioned sync snapshot into the connected cloud folder.
 *
 * @param {object} config
 * @param {string} plaintextJson
 * @param {string} passphrase
 */
export async function pushCloudSyncSnapshot(config, plaintextJson, passphrase) {
  await cloudSyncPermission(config, true);
  const envelope = await encryptVaultPayload(plaintextJson, passphrase, { purpose: 'sync' });
  const serialized = JSON.stringify(envelope);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `url-drawer-sync-vault-${stamp}-${crypto.randomUUID().slice(0, 8)}.json`;

  const fileHandle = await config.handle.getFileHandle(name, { create: true });
  let stream;
  try {
    stream = await fileHandle.createWritable();
    await stream.write(serialized);
    await stream.close();
    const verify = await (await fileHandle.getFile()).text();
    if (verify !== serialized) throw new Error('동기화 암호화 파일 검증에 실패했습니다.');
  } catch (error) {
    await stream?.abort().catch(() => {});
    throw error;
  }

  const next = { ...config, lastPushed: Date.now(), lastFile: name };
  await storeLocalConfig(STORAGE_KEY, next);
  return { name, size: bytes(serialized), at: next.lastPushed, config: next };
}

/**
 * Lists valid encrypted sync snapshots inside the connected cloud folder (newest first).
 *
 * @param {object} config
 */
export async function listCloudSyncSnapshots(config) {
  await cloudSyncPermission(config, false);
  const entries = [];
  let scanned = 0;
  for await (const [name, handle] of config.handle.entries()) {
    if (++scanned > 2000) break;
    if (handle.kind !== 'file' || !SYNC_FILE_PATTERN.test(name)) continue;
    const file = await handle.getFile();
    entries.push({ name, size: file.size, modified: file.lastModified });
  }
  return entries.sort((a, b) => b.modified - a.modified || b.name.localeCompare(a.name));
}

/**
 * Reads and decrypts a chosen encrypted sync snapshot using the user's passphrase.
 *
 * @param {object} config
 * @param {string} fileName
 * @param {string} passphrase
 */
export async function readCloudSyncSnapshot(config, fileName, passphrase) {
  await cloudSyncPermission(config, true);
  if (!SYNC_FILE_PATTERN.test(fileName)) {
    throw new Error('URL 서랍 암호화 동기화 파일이 아닙니다.');
  }
  const fileHandle = await config.handle.getFileHandle(fileName);
  const text = await (await fileHandle.getFile()).text();
  validateVaultEnvelope(text);
  const decrypted = await decryptVaultPayload(text, passphrase);
  if (decrypted.purpose !== 'sync') {
    throw new Error('동기화용 암호화 파일이 아닙니다. 백업 또는 마이그레이션 탭에서 복원하세요.');
  }
  const next = { ...config, lastPulled: Date.now() };
  await storeLocalConfig(STORAGE_KEY, next);
  return { ...decrypted, config: next };
}

/**
 * Incrementally encrypts and pushes offline archive pages into the cloud sync folder.
 *
 * @param {object} config
 * @param {string} passphrase
 * @param {{ sourceDirHandle?: FileSystemDirectoryHandle, onProgress?: (p: object) => void }} [options]
 */
export async function pushCloudSyncArchives(config, passphrase, { sourceDirHandle = null, onProgress = () => {} } = {}) {
  await cloudSyncPermission(config, true);
  return pushEncryptedArchives(config.handle, passphrase, {
    sourceDirHandle,
    subdir: SYNC_ARCHIVES_SUBDIR,
    onProgress,
  });
}

/**
 * Inspects encrypted offline archive pages available in the cloud sync folder.
 *
 * @param {object} config
 * @param {string} passphrase
 */
export async function inspectCloudSyncArchives(config, passphrase) {
  await cloudSyncPermission(config, false);
  return inspectEncryptedArchives(config.handle, passphrase, { subdir: SYNC_ARCHIVES_SUBDIR });
}

/**
 * Pulls and decrypts offline archive pages from the cloud sync folder into the connected local archive library.
 *
 * @param {object} config
 * @param {string} passphrase
 * @param {{ destDirHandle?: FileSystemDirectoryHandle, onProgress?: (p: object) => void }} [options]
 */
export async function pullCloudSyncArchives(config, passphrase, { destDirHandle = null, onProgress = () => {} } = {}) {
  await cloudSyncPermission(config, true);
  return pullEncryptedArchives(config.handle, passphrase, {
    destDirHandle,
    subdir: SYNC_ARCHIVES_SUBDIR,
    onProgress,
  });
}
