/**
 * @fileoverview Samsung Secure Folder-inspired AES-256-GCM Secret URL Vault.
 *
 * All hidden URLs, titles, categories, and memos are encrypted at rest inside a
 * single AES-256-GCM + PBKDF2-SHA-256 (600,000 iterations) envelope stored separately
 * from the regular IndexedDB catalog so hidden items never appear in normal search,
 * Link Drawer, Trash, Popup counts, or regular exports.
 */

import { safeText, uid, urlInfo } from './core.js';
import { cleanCategoryName } from './categories.js';
import {
  VAULT_ITERATIONS,
  decryptVaultPayload,
  encryptVaultPayload,
  validateVaultEnvelope,
} from './crypto-vault.js';

export const SECRET_VAULT_KEY = 'drawerSecretVaultEnvelope';
export const SECRET_VAULT_LOCK_MINUTES_KEY = 'drawerSecretVaultLockMinutes';
const MAX_SECRET_ITEMS = 2000;

function resolveStorage(storage) {
  const target = storage || globalThis.chrome?.storage?.local;
  if (!target) throw new Error('로컬 저장소에 접근할 수 없습니다.');
  return target;
}

function cleanSecretItem(item) {
  const info = urlInfo(item?.url, true);
  const now = Date.now();
  return {
    id: typeof item?.id === 'string' && item.id.trim() ? item.id.trim().slice(0, 80) : uid(),
    url: info.url,
    key: info.key,
    title: safeText(String(item?.title || '').trim() || info.host, 200, '제목'),
    category: cleanCategoryName(item?.category || ''),
    note: safeText(item?.note || '', 10000, '메모'),
    createdAt: Number.isSafeInteger(item?.createdAt) && item.createdAt > 0 ? item.createdAt : now,
    updatedAt: Number.isSafeInteger(item?.updatedAt) && item.updatedAt > 0 ? item.updatedAt : now,
  };
}

/**
 * Checks whether a Secret Folder vault has been initialized.
 */
export async function hasSecretVault(storage) {
  const store = resolveStorage(storage);
  const res = await store.get(SECRET_VAULT_KEY);
  return Boolean(res?.[SECRET_VAULT_KEY]);
}

/**
 * Reads auto-lock timeout preference in minutes (0 = manual lock only).
 */
export async function readSecretAutoLockMinutes(storage) {
  const store = resolveStorage(storage);
  const res = await store.get(SECRET_VAULT_LOCK_MINUTES_KEY);
  const mins = Number(res?.[SECRET_VAULT_LOCK_MINUTES_KEY]);
  return [0, 5, 15, 30].includes(mins) ? mins : 15;
}

/**
 * Persists auto-lock timeout preference in minutes.
 */
export async function writeSecretAutoLockMinutes(minutes, storage) {
  const safe = [0, 5, 15, 30].includes(Number(minutes)) ? Number(minutes) : 15;
  const store = resolveStorage(storage);
  await store.set({ [SECRET_VAULT_LOCK_MINUTES_KEY]: safe });
  return safe;
}

/**
 * Creates a brand-new empty AES-256-GCM Secret Folder protected by `passphrase`.
 */
export async function createSecretVault(passphrase, { storage, iterations = VAULT_ITERATIONS } = {}) {
  const store = resolveStorage(storage);
  const existing = await store.get(SECRET_VAULT_KEY);
  if (existing?.[SECRET_VAULT_KEY]) {
    throw new Error('이미 보안 폴더가 생성되어 있습니다. 비밀번호로 잠금을 해제하세요.');
  }
  const payload = JSON.stringify({ version: 1, items: [] });
  const envelope = await encryptVaultPayload(payload, passphrase, { purpose: 'secret-vault', iterations });
  await store.set({ [SECRET_VAULT_KEY]: envelope });
  return { items: [], envelope };
}

/**
 * Unlocks and decrypts the Secret Folder using the user's passphrase.
 */
export async function unlockSecretVault(passphrase, { storage } = {}) {
  const store = resolveStorage(storage);
  const res = await store.get(SECRET_VAULT_KEY);
  const envelope = res?.[SECRET_VAULT_KEY];
  if (!envelope) throw new Error('보안 폴더가 아직 설정되지 않았습니다.');
  const decrypted = await decryptVaultPayload(envelope, passphrase);
  if (decrypted.purpose !== 'secret-vault') {
    throw new Error('보안 폴더 암호화 데이터가 올바르지 않습니다.');
  }
  let parsed;
  try {
    parsed = JSON.parse(decrypted.plaintext);
  } catch {
    throw new Error('보안 폴더 내부 데이터가 손상되었습니다.');
  }
  const rawItems = Array.isArray(parsed?.items) ? parsed.items : [];
  const items = rawItems.map(cleanSecretItem).sort((a, b) => b.updatedAt - a.updatedAt);
  return { items, createdAt: decrypted.createdAt };
}

/**
 * Encrypts and persists the full Secret Folder item list with a fresh random salt and IV.
 */
export async function saveSecretVault(passphrase, items, { storage, iterations = VAULT_ITERATIONS } = {}) {
  if (!Array.isArray(items) || items.length > MAX_SECRET_ITEMS) {
    throw new Error(`보안 폴더에는 최대 ${MAX_SECRET_ITEMS.toLocaleString()}개까지 저장할 수 있습니다.`);
  }
  const clean = items.map(cleanSecretItem).sort((a, b) => b.updatedAt - a.updatedAt);
  const store = resolveStorage(storage);
  const payload = JSON.stringify({ version: 1, items: clean });
  const envelope = await encryptVaultPayload(payload, passphrase, { purpose: 'secret-vault', iterations });
  await store.set({ [SECRET_VAULT_KEY]: envelope });
  return clean;
}

/**
 * Adds one or more URL entries to an unlocked Secret Folder, skipping exact URL duplicates.
 */
export async function addSecretItems(passphrase, existingItems, entries, { storage, iterations = VAULT_ITERATIONS } = {}) {
  const current = Array.isArray(existingItems) ? [...existingItems] : [];
  const seen = new Set(current.map(item => item.key));
  let added = 0;
  let skipped = 0;
  for (const entry of entries) {
    const clean = cleanSecretItem(entry);
    if (seen.has(clean.key)) {
      skipped++;
      continue;
    }
    seen.add(clean.key);
    current.unshift(clean);
    added++;
  }
  const items = await saveSecretVault(passphrase, current, { storage, iterations });
  return { items, added, skipped };
}

/**
 * Re-encrypts the Secret Folder under a new passphrase after verifying the current passphrase.
 */
export async function changeSecretVaultPassword(currentPass, nextPass, { storage, iterations = VAULT_ITERATIONS } = {}) {
  const { items } = await unlockSecretVault(currentPass, { storage });
  await saveSecretVault(nextPass, items, { storage, iterations });
  return items;
}

/**
 * Returns the already-encrypted AES-256-GCM envelope for zero-plaintext export.
 */
export async function exportSecretVaultEnvelope(storage) {
  const store = resolveStorage(storage);
  const res = await store.get(SECRET_VAULT_KEY);
  const envelope = res?.[SECRET_VAULT_KEY];
  if (!envelope) throw new Error('내보낼 보안 폴더 데이터가 없습니다.');
  return validateVaultEnvelope(envelope);
}

/**
 * Imports an exported encrypted Secret Folder file (merges into current vault if unlocked,
 * or restores directly if no vault exists yet).
 */
export async function importSecretVaultFile(raw, filePassphrase, { currentPassphrase, existingItems, storage, iterations = VAULT_ITERATIONS } = {}) {
  const decrypted = await decryptVaultPayload(raw, filePassphrase);
  if (decrypted.purpose !== 'secret-vault') {
    throw new Error('보안 폴더 전용 암호화 파일이 아닙니다.');
  }
  const parsed = JSON.parse(decrypted.plaintext);
  const incoming = Array.isArray(parsed?.items) ? parsed.items : [];
  if (currentPassphrase && Array.isArray(existingItems)) {
    return addSecretItems(currentPassphrase, existingItems, incoming, { storage, iterations });
  }
  const items = await saveSecretVault(filePassphrase, incoming, { storage, iterations });
  return { items, added: items.length, skipped: 0 };
}

/**
 * Permanently destroys the encrypted Secret Folder from local storage.
 */
export async function destroySecretVault(storage) {
  const store = resolveStorage(storage);
  await store.remove([SECRET_VAULT_KEY]);
}
