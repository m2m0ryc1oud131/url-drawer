import test from 'node:test';
import assert from 'node:assert/strict';
import { installFakeIndexedDB } from './fake-indexeddb.js';
import {
  createVaultKeySession,
  decryptVaultBytes,
  decryptVaultPayload,
  encryptVaultBytes,
  encryptVaultPayload,
} from '../src/crypto-vault.js';
import { ZipWriter, readZipStore } from '../src/zip.js';
import { openBackup, sealBackup } from '../src/data-protect.js';
import {
  RESTORED_CLOSED_URLS_KEY,
  collectFullExtras,
  importFullExtras,
  summarizeExtras,
} from '../src/full-snapshot.js';
import {
  buildComprehensiveZipBlob,
  inspectEncryptedArchives,
  pullEncryptedArchives,
  pushEncryptedArchives,
  restoreArchivesFromZipBundle,
  unpackComprehensiveZipFile,
} from '../src/archive-sync.js';
import { createMigration, importMigration, validateMigration } from '../src/migration.js';
import { cloudSnapshot, verifyCloudText } from '../src/drive.js';
import { createSecretVault, saveSecretVault, unlockSecretVault, SECRET_VAULT_KEY } from '../src/secret-vault.js';
import { CUSTOM_CATEGORIES_KEY } from '../src/categories.js';
import { SEASON_THEME_MODE_KEY } from '../src/season-theme.js';
import { fingerprint } from '../src/core.js';
import { transaction } from '../src/database.js';

installFakeIndexedDB();
globalThis.__URL_DRAWER_TEST_DB = 'url-drawer-test-full-backup-sync';

const TEST_ITERATIONS = 100000;

async function resetTestDb() {
  await transaction('readwrite', async db => {
    for (const r of await db.all()) await db.remove(r.id);
  });
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    async get(keys) {
      if (keys == null) return Object.fromEntries(map.entries());
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (map.has(k)) out[k] = structuredClone(map.get(k));
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, structuredClone(v));
    },
    async remove(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) map.delete(k);
    },
    dump() { return Object.fromEntries(map.entries()); },
  };
}

class MockFileHandle {
  constructor(name, bytes = new Uint8Array(0)) {
    this.kind = 'file';
    this.name = name;
    this._bytes = new Uint8Array(bytes);
    this.lastModified = Date.now();
  }
  async getFile() {
    const data = new Uint8Array(this._bytes);
    const modified = this.lastModified;
    return {
      name: this.name,
      size: data.byteLength,
      lastModified: modified,
      async arrayBuffer() { return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); },
      async text() { return new TextDecoder().decode(data); },
      slice(start = 0, end = data.byteLength) {
        const sub = data.subarray(start, end);
        return {
          size: sub.byteLength,
          async arrayBuffer() { return sub.buffer.slice(sub.byteOffset, sub.byteOffset + sub.byteLength); },
          async text() { return new TextDecoder().decode(sub); },
        };
      },
    };
  }
  async createWritable() {
    const chunks = [];
    return {
      write: async data => {
        if (typeof data === 'string') chunks.push(new TextEncoder().encode(data));
        else if (data instanceof Uint8Array) chunks.push(new Uint8Array(data));
        else if (data instanceof ArrayBuffer) chunks.push(new Uint8Array(data));
        else if (data instanceof Blob) chunks.push(new Uint8Array(await data.arrayBuffer()));
      },
      close: async () => {
        const total = chunks.reduce((s, c) => s + c.byteLength, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
        this._bytes = out;
        this.lastModified = Date.now();
      },
      abort: async () => { chunks.length = 0; },
    };
  }
}

class MockDirHandle {
  constructor(name) {
    this.kind = 'directory';
    this.name = name;
    this._children = new Map();
  }
  async queryPermission() { return 'granted'; }
  async requestPermission() { return 'granted'; }
  async getFileHandle(name, { create = false } = {}) {
    const existing = this._children.get(name);
    if (existing) {
      if (existing.kind !== 'file') throw new Error('TypeMismatchError');
      return existing;
    }
    if (!create) {
      const err = new Error(`Not found: ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
    const created = new MockFileHandle(name);
    this._children.set(name, created);
    return created;
  }
  async getDirectoryHandle(name, { create = false } = {}) {
    const existing = this._children.get(name);
    if (existing) {
      if (existing.kind !== 'directory') throw new Error('TypeMismatchError');
      return existing;
    }
    if (!create) {
      const err = new Error(`Not found: ${name}`);
      err.name = 'NotFoundError';
      throw err;
    }
    const created = new MockDirHandle(name);
    this._children.set(name, created);
    return created;
  }
  async *entries() {
    for (const pair of this._children.entries()) yield pair;
  }
}

async function seedMockArchiveLibrary(rootDir) {
  const id1 = '11111111-1111-4111-8111-111111111111';
  const id2 = '22222222-2222-4222-8222-222222222222';
  const archivesDir = await rootDir.getDirectoryHandle('archives', { create: true });

  const dir1 = await archivesDir.getDirectoryHandle(id1, { create: true });
  const assets1 = await dir1.getDirectoryHandle('assets', { create: true });
  const binData = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);
  const write = async (dir, name, content) => {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(content);
    await w.close();
  };

  await write(dir1, 'index.html', '<!doctype html><h1>Offline Page 1</h1>');
  await write(dir1, 'NOTE.md', '# Page 1 Note\n\nImportant memo');
  await write(dir1, 'entry.json', JSON.stringify({ id: id1, title: '오프라인 문서 1', url: 'https://example.com/p1', createdAt: 1700000100000, bytes: 2048 }));
  await write(assets1, 'cover.png', binData);

  const dir2 = await archivesDir.getDirectoryHandle(id2, { create: true });
  await write(dir2, 'index.html', '<!doctype html><h1>Offline Page 2</h1>');
  await write(dir2, 'entry.json', JSON.stringify({ id: id2, title: '오프라인 문서 2', url: 'https://example.com/p2', createdAt: 1700000200000, bytes: 1024 }));

  const libraryJson = {
    app: 'url-drawer-library',
    version: 1,
    updatedAt: 1700000200000,
    entries: [
      { id: id2, title: '오프라인 문서 2', url: 'https://example.com/p2', createdAt: 1700000200000, bytes: 1024, saved: 2, failed: 0, excluded: 0 },
      { id: id1, title: '오프라인 문서 1', url: 'https://example.com/p1', createdAt: 1700000100000, bytes: 2048, saved: 4, failed: 0, excluded: 0 },
    ],
  };
  const editsJson = {
    app: 'url-drawer-archive-edits',
    version: 1,
    edits: [
      { id: id1, title: '수정된 오프라인 문서 1', note: '메모1', memo: '메모1', updatedAt: 1700000500000, deletedAt: 0 },
    ],
  };
  const passwordsJson = {
    app: 'url-drawer-archive-passwords',
    version: 2,
    cipher: 'AES-GCM',
    salt: 'AAAAAAAAAAAAAAAAAAAAAA==',
    iv: 'AAAAAAAAAAAAAAAA',
    ciphertext: 'dummy-encrypted-passwords',
    ids: [id1],
  };

  await write(rootDir, 'library.json', JSON.stringify(libraryJson));
  await write(rootDir, 'archive-edits.json', JSON.stringify(editsJson));
  await write(rootDir, 'archive-passwords.json', JSON.stringify(passwordsJson));
  return { id1, id2, binData };
}

test('UDV1 바이너리 청크 AES-256-GCM 암호화 왕복·세션 재사용·변조/절단 차단', async () => {
  const payload = new Uint8Array(13579);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 11) & 0xff;

  const session = await createVaultKeySession('StrongPass!2026', { iterations: TEST_ITERATIONS });
  const encrypted = await encryptVaultBytes(payload, session, {
    purpose: 'archive-sync',
    entryId: 'chunk-test-1',
    chunkSize: 4096,
  });

  // Decrypt with session (fast path) and with raw passphrase (cold PC #2 path)
  const dec1 = await decryptVaultBytes(encrypted, session);
  assert.deepEqual(dec1.bytes, payload);
  const dec2 = await decryptVaultBytes(encrypted, 'StrongPass!2026');
  assert.deepEqual(dec2.bytes, payload);

  // Empty 0-byte edge case
  const emptyEnc = await encryptVaultBytes(new Uint8Array(0), session, { entryId: 'empty' });
  const emptyDec = await decryptVaultBytes(emptyEnc, session);
  assert.equal(emptyDec.bytes.byteLength, 0);

  // Wrong passphrase rejected
  await assert.rejects(decryptVaultBytes(encrypted, 'WrongPass!2026'), /비밀번호/);

  // Body tamper rejected
  const tampered = new Uint8Array(encrypted);
  tampered[tampered.byteLength - 5] ^= 0x01;
  await assert.rejects(decryptVaultBytes(tampered, session), /변조/);

  // Truncated last chunk rejected (isFinal AAD prevents silent truncation)
  const truncated = encrypted.subarray(0, encrypted.byteLength - 500);
  await assert.rejects(decryptVaultBytes(truncated, session), /손상|변조/);
});

test('ZIP32 STORE 작성기와 리더 왕복·CRC32 변조 탐지', async () => {
  const chunks = [];
  const sink = {
    async write(data) { chunks.push(new Uint8Array(data)); },
    async close() {},
    async abort() {},
  };
  const writer = new ZipWriter(sink);
  const bin = new Uint8Array([0, 1, 2, 255, 128, 64, 32]);
  await writer.text('hello/readme.txt', '안녕하세요 URL 서랍');
  await writer.add('assets/raw.bin', new Blob([bin]).stream());
  await writer.finish();
  const blob = new Blob(chunks);

  const entries = await readZipStore(blob);
  assert.equal(entries.length, 2);
  assert.equal(await entries[0].readText(), '안녕하세요 URL 서랍');
  assert.deepEqual(await entries[1].readBytes(), bin);

  // Corrupt 1 byte inside payload and verify CRC32 fails
  const corrupted = new Uint8Array(await blob.arrayBuffer());
  const textIdx = new TextDecoder('latin1').decode(corrupted).indexOf('URL');
  corrupted[textIdx] ^= 0xff;
  const badEntries = await readZipStore(corrupted);
  await assert.rejects(badEntries[0].readText(), /CRC-32/);
});

test('9대 영역 종합 백업(extras) 무결성 봉인·변조 차단·무손실 멱등 복원 및 보안 폴더 충돌 보호', async () => {
  await resetTestDb();
  const storageA = createMemoryStorage({
    [CUSTOM_CATEGORIES_KEY]: ['논문', '디자인'],
    [SEASON_THEME_MODE_KEY]: 'christmas',
  });
  await createSecretVault('SecretVaultPass!99', { storage: storageA, iterations: TEST_ITERATIONS });
  await saveSecretVault('SecretVaultPass!99', [
    { url: 'https://secret.example.com/private', title: '비밀 자료', category: '업무', note: '숨김 메모' },
  ], { storage: storageA, iterations: TEST_ITERATIONS });

  const now = Date.now();
  const recTabs = [{ url: 'https://example.com/open-1', title: '열린 탭', note: '', pinned: true, windowOrder: 0, index: 0 }];
  const recHash = await fingerprint(recTabs);
  const activeRec = {
    id: 'rec-manual-1', type: 'recovery.manual', title: '수동 복구본', note: '', tabs: recTabs, hash: recHash,
    windows: 1, createdAt: now - 2000, updatedAt: now - 2000, deletedAt: null, rev: 1,
  };
  const trashedRec = {
    id: 'rec-trashed-1', type: 'recovery.closed', title: '휴지통 복구본', note: '', tabs: recTabs, hash: recHash,
    windows: 1, createdAt: now - 3000, updatedAt: now - 1000, deletedAt: now - 500, rev: 1,
  };
  const trashedFolder = {
    id: 'folder-trashed-1', type: 'folder', title: '지운 폴더', parentId: '',
    previousParentId: '', previousItemIds: ['link-1'], createdAt: now - 5000, updatedAt: now - 400, deletedAt: now - 400,
  };
  const linkRec = {
    id: 'link-1', type: 'link', url: 'https://example.com/item', key: 'https://example.com/item',
    title: '일반 링크', note: '메모', tags: ['tag'], category: '개발', folderId: '',
    source: '직접 입력', sourcePath: '', archived: false, favorite: true,
    createdAt: now - 6000, updatedAt: now - 6000, deletedAt: null, rev: 1,
  };

  await transaction('readwrite', async db => {
    await db.put(linkRec);
    await db.put(activeRec);
    await db.put(trashedRec);
    await db.put(trashedFolder);
    await db.put({ id: '__settings', type: 'settings', value: { automatic: true, startupPrompt: false, autoRestore: false, tabDelayMs: 750, backupInterval: 'daily', duplicatePolicy: 'newer' }, updatedAt: now });
  });

  const extras = await collectFullExtras({
    storage: storageA,
    closedNoteUrls: ['https://closed.example.com/1', 'https://closed.example.com/2'],
    recentSessionUrls: ['https://closed.example.com/2', 'https://closed.example.com/3'],
    archiveManifest: {
      folderName: 'url-drawer-data',
      entries: [{ id: '11111111-1111-4111-8111-111111111111', title: '보관본', url: 'https://example.com/p1', createdAt: now, updatedAt: now, deletedAt: 0, bytes: 1024 }],
      hasPasswords: true,
    },
  });

  const sealed = await sealBackup([linkRec], { kind: 'full', extras });
  const raw = JSON.stringify(sealed);
  // Secret URL must NEVER appear in plaintext JSON!
  assert.equal(raw.includes('secret.example.com'), false);

  const opened = await openBackup(raw);
  const summary = summarizeExtras(opened.extras);
  assert.equal(summary.recovery, 1);
  assert.equal(summary.trashedRecovery, 1);
  assert.equal(summary.trashedFolders, 1);
  assert.equal(summary.hasSettings, true);
  assert.equal(summary.customCategories, 2);
  assert.equal(summary.hasSeasonTheme, true);
  assert.equal(summary.hasSecretVault, true);
  assert.equal(summary.closedUrls, 3);
  assert.equal(summary.archiveEntries, 1);

  // Tampering any extras field invalidates SHA-256 integrity
  await assert.rejects(openBackup(raw.replace('christmas', 'off')), /무결성/);

  // Google Drive cloudSnapshot with extras also verifies cleanly
  const driveSnap = await cloudSnapshot([linkRec], { extras });
  assert.equal(driveSnap.hasExtras, true);
  assert.equal(await verifyCloudText(driveSnap.text), driveSnap.text);

  // Restore into a clean PC #2 database & storage
  await resetTestDb();
  const storageB = createMemoryStorage({ [CUSTOM_CATEGORIES_KEY]: ['기존카테고리'] });
  const applied = await importFullExtras(opened.extras, {
    apply: true,
    restoreSettings: true,
    restoreSecretVault: true,
    restoreClosedTabs: true,
    storage: storageB,
  });
  assert.equal(applied.recoveryAdded, 2);
  assert.equal(applied.trashedFoldersAdded, 1);
  assert.equal(applied.customCategoriesAdded, 2);
  assert.equal(applied.settingsApplied, true);
  assert.equal(applied.seasonThemeApplied, true);
  assert.equal(applied.secretVaultApplied, true);
  assert.equal(applied.closedUrlsAdded, 3);

  // Additive custom category merge preserved existing PC #2 category!
  const bDump = storageB.dump();
  assert.deepEqual(new Set(bDump[CUSTOM_CATEGORIES_KEY]), new Set(['기존카테고리', '논문', '디자인']));
  assert.equal(bDump[SEASON_THEME_MODE_KEY], 'christmas');
  assert.equal(bDump[RESTORED_CLOSED_URLS_KEY].length, 3);

  // Restored Secret Folder unlocks on PC #2 with the original password!
  const unlocked = await unlockSecretVault('SecretVaultPass!99', { storage: storageB });
  assert.equal(unlocked.items.length, 1);
  assert.equal(unlocked.items[0].url, 'https://secret.example.com/private');

  // Idempotent second restore
  const second = await importFullExtras(opened.extras, { apply: true, restoreSettings: true, storage: storageB });
  assert.equal(second.recoveryAdded, 0);
  assert.equal(second.trashedFoldersAdded, 0);
  assert.equal(second.secretVaultStatus, 'same');

  // Secret Folder conflict protection when PC #2 has a DIFFERENT secret vault
  const storageConflict = createMemoryStorage();
  await createSecretVault('DifferentPass!88', { storage: storageConflict, iterations: TEST_ITERATIONS });
  const conflictPreview = await importFullExtras(opened.extras, {
    apply: true,
    restoreSecretVault: true,
    overwriteSecretVault: false,
    storage: storageConflict,
  });
  assert.equal(conflictPreview.secretVaultStatus, 'conflict');
  assert.equal(conflictPreview.secretVaultApplied, false);
  // Original PC #2 secret vault remains intact!
  const stillOriginal = await unlockSecretVault('DifferentPass!88', { storage: storageConflict });
  assert.equal(stillOriginal.items.length, 0);

  // Explicit overwrite replaces when user opts in
  const overwritten = await importFullExtras(opened.extras, {
    apply: true,
    restoreSecretVault: true,
    overwriteSecretVault: true,
    storage: storageConflict,
  });
  assert.equal(overwritten.secretVaultStatus, 'overwrite');
  assert.equal(overwritten.secretVaultApplied, true);
  assert.ok(storageConflict.dump()[SECRET_VAULT_KEY]);
  const unlockedAfter = await unlockSecretVault('SecretVaultPass!99', { storage: storageConflict });
  assert.equal(unlockedAfter.items[0].url, 'https://secret.example.com/private');
});

test('오프라인 보관 페이지 증분 암호화 동기화(push → 변경 없음 건너뜀 → 다른 PC pull) 및 종합 ZIP 번들 복원', async () => {
  const pc1Archive = new MockDirHandle('url-drawer-data');
  const { id1, id2, binData } = await seedMockArchiveLibrary(pc1Archive);
  const cloudSyncDir = new MockDirHandle('OneDrive-URL-Drawer');

  // 1. First push uploads both archive entries encrypted
  const push1 = await pushEncryptedArchives(cloudSyncDir, 'CloudSyncPass!2026', {
    sourceDirHandle: pc1Archive,
    iterations: TEST_ITERATIONS,
  });
  assert.equal(push1.total, 2);
  assert.equal(push1.uploaded, 2);
  assert.equal(push1.skipped, 0);
  assert.equal(push1.failed.length, 0);

  // 2. Second push skips unchanged archive entries incrementally!
  const push2 = await pushEncryptedArchives(cloudSyncDir, 'CloudSyncPass!2026', {
    sourceDirHandle: pc1Archive,
    iterations: TEST_ITERATIONS,
  });
  assert.equal(push2.uploaded, 0);
  assert.equal(push2.skipped, 2);

  // 3. Inspect from cloud sync folder
  const inspected = await inspectEncryptedArchives(cloudSyncDir, 'CloudSyncPass!2026');
  assert.equal(inspected.present, true);
  assert.equal(inspected.entryCount, 2);
  assert.equal(inspected.hasPasswords, true);

  // 4. Pull into fresh PC #2 archive directory
  const pc2Archive = new MockDirHandle('url-drawer-data');
  const pull1 = await pullEncryptedArchives(cloudSyncDir, 'CloudSyncPass!2026', {
    destDirHandle: pc2Archive,
    onProgress: () => {},
  });
  assert.equal(pull1.restored, 2);
  assert.equal(pull1.skipped, 0);
  assert.equal(pull1.passwordsRestored, true);

  // Verify nested binary file & NOTE.md & library.json restored byte-for-byte
  const archivesRoot = await pc2Archive.getDirectoryHandle('archives');
  const restoredDir1 = await archivesRoot.getDirectoryHandle(id1);
  const restoredAssets = await restoredDir1.getDirectoryHandle('assets');
  const restoredBin = new Uint8Array(await (await (await restoredAssets.getFileHandle('cover.png')).getFile()).arrayBuffer());
  assert.deepEqual(restoredBin, binData);
  const restoredNote = await (await (await restoredDir1.getFileHandle('NOTE.md')).getFile()).text();
  assert.match(restoredNote, /Important memo/);

  // 5. Second pull skips already-present entries and preserves existing password file
  const pull2 = await pullEncryptedArchives(cloudSyncDir, 'CloudSyncPass!2026', {
    destDirHandle: pc2Archive,
  });
  assert.equal(pull2.restored, 0);
  assert.equal(pull2.skipped, 2);
  assert.equal(pull2.passwordFileSkipped, true);

  // 6. Comprehensive single-file ZIP backup bundle round-trip
  const sealed = await sealBackup([]);
  const outerVault = await encryptVaultPayload(JSON.stringify(sealed), 'ZipBundlePass!2026', {
    purpose: 'backup',
    iterations: TEST_ITERATIONS,
  });
  const zipRes = await buildComprehensiveZipBlob({
    vaultJsonText: JSON.stringify(outerVault),
    passphrase: 'ZipBundlePass!2026',
    sourceDirHandle: pc1Archive,
    includeArchives: true,
    iterations: TEST_ITERATIONS,
  });
  assert.equal(zipRes.archiveCount, 2);

  const unpacked = await unpackComprehensiveZipFile(zipRes.blob);
  assert.equal(unpacked.hasArchives, true);
  const decryptedOuter = await decryptVaultPayload(unpacked.vaultJsonText, 'ZipBundlePass!2026');
  assert.equal(decryptedOuter.purpose, 'backup');

  const pc3Archive = new MockDirHandle('url-drawer-data');
  const zipRestore = await restoreArchivesFromZipBundle(unpacked, 'ZipBundlePass!2026', {
    destDirHandle: pc3Archive,
  });
  assert.equal(zipRestore.restored, 2);
  const pc3Archives = await pc3Archive.getDirectoryHandle('archives');
  const pc3Dir2 = await pc3Archives.getDirectoryHandle(id2);
  const html2 = await (await (await pc3Dir2.getFileHandle('index.html')).getFile()).text();
  assert.match(html2, /Offline Page 2/);
});

test('PC 마이그레이션(schemaVersion 2)에서도 휴지통 폴더·커스텀 카테고리·시즌 테마·보안 폴더·닫은 탭 기록이 함께 이전된다', async () => {
  await resetTestDb();
  const storageA = createMemoryStorage({
    [CUSTOM_CATEGORIES_KEY]: ['리서치'],
    [SEASON_THEME_MODE_KEY]: 'off',
  });
  await createSecretVault('MigSecretPass!77', { storage: storageA, iterations: TEST_ITERATIONS });
  await saveSecretVault('MigSecretPass!77', [
    { url: 'https://hidden.example.org/doc', title: '이전 비밀문서' },
  ], { storage: storageA, iterations: TEST_ITERATIONS });

  const now = Date.now();
  await transaction('readwrite', async db => {
    await db.put({ id: 'tf-1', type: 'folder', title: '삭제된 폴더', parentId: '', previousParentId: '', previousItemIds: [], createdAt: now - 1000, updatedAt: now, deletedAt: now });
  });

  const pkg = await createMigration('2.0.0', {
    storage: storageA,
    closedNoteUrls: ['https://closed.example.org/mig'],
  });
  const raw = JSON.stringify(pkg);
  const validated = await validateMigration(raw);
  assert.equal(validated.trashedFolders.length, 1);
  assert.deepEqual(validated.customCategories, ['리서치']);
  assert.equal(validated.seasonThemeMode, 'off');
  assert.ok(validated.secretVault?.envelope);
  assert.deepEqual(validated.closedTabNote.urls, ['https://closed.example.org/mig']);

  await resetTestDb();
  const storageB = createMemoryStorage();
  const imported = await importMigration(raw, {
    apply: true,
    restoreSettings: true,
    restoreSecretVault: true,
    restoreClosedTabs: true,
    storage: storageB,
  });
  assert.equal(imported.extras.trashedFoldersAdded, 1);
  assert.equal(imported.extras.customCategoriesAdded, 1);
  assert.equal(imported.extras.seasonThemeApplied, true);
  assert.equal(imported.extras.secretVaultApplied, true);
  assert.equal(imported.extras.closedUrlsAdded, 1);

  const unlocked = await unlockSecretVault('MigSecretPass!77', { storage: storageB });
  assert.equal(unlocked.items[0].url, 'https://hidden.example.org/doc');
});
