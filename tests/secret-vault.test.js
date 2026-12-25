import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SECRET_VAULT_KEY,
  addSecretItems,
  changeSecretVaultPassword,
  createSecretVault,
  destroySecretVault,
  exportSecretVaultEnvelope,
  hasSecretVault,
  importSecretVaultFile,
  unlockSecretVault,
} from '../src/secret-vault.js';
import { allCategories, cleanCategoryName, suggestCategory } from '../src/categories.js';

function memoryStorage() {
  const map = new Map();
  return {
    async get(keys) {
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
    raw: map,
  };
}

test('보안 폴더는 AES-256-GCM으로 숨김 URL을 암호화 저장하고 평문을 노출하지 않는다', async () => {
  const storage = memoryStorage();
  assert.equal(await hasSecretVault(storage), false);
  await createSecretVault('Secret#Pass2026', { storage, iterations: 100000 });
  assert.equal(await hasSecretVault(storage), true);

  const added = await addSecretItems('Secret#Pass2026', [], [
    { url: 'https://private.example.com/bank', title: '개인 금융', category: '쇼핑 · 생활', note: '비밀 메모' },
    { url: 'https://private.example.com/bank', title: '중복 테스트' },
  ], { storage, iterations: 100000 });
  assert.equal(added.added, 1);
  assert.equal(added.skipped, 1);

  const rawBlob = JSON.stringify(storage.raw.get(SECRET_VAULT_KEY));
  assert.ok(!rawBlob.includes('private.example.com'));
  assert.ok(!rawBlob.includes('비밀 메모'));

  await assert.rejects(() => unlockSecretVault('Wrong#Pass2026', { storage }), /비밀번호가 일치하지 않거나/);
  const unlocked = await unlockSecretVault('Secret#Pass2026', { storage });
  assert.equal(unlocked.items.length, 1);
  assert.equal(unlocked.items[0].category, '쇼핑 · 생활');
});

test('보안 폴더 비밀번호 변경, 암호화 내보내기/가져오기, 초기화가 정상 동작한다', async () => {
  const storage = memoryStorage();
  await createSecretVault('OldSecret#1234', { storage, iterations: 100000 });
  await addSecretItems('OldSecret#1234', [], [{ url: 'https://github.com/secret/repo', title: '비공개 저장소' }], { storage, iterations: 100000 });

  await changeSecretVaultPassword('OldSecret#1234', 'NewSecret#5678', { storage, iterations: 100000 });
  await assert.rejects(() => unlockSecretVault('OldSecret#1234', { storage }));
  const unlocked = await unlockSecretVault('NewSecret#5678', { storage });
  assert.equal(unlocked.items.length, 1);

  const exported = await exportSecretVaultEnvelope(storage);
  const freshStorage = memoryStorage();
  const imported = await importSecretVaultFile(JSON.stringify(exported), 'NewSecret#5678', { storage: freshStorage, iterations: 100000 });
  assert.equal(imported.added, 1);
  assert.equal((await unlockSecretVault('NewSecret#5678', { storage: freshStorage })).items[0].url, 'https://github.com/secret/repo');

  await destroySecretVault(storage);
  assert.equal(await hasSecretVault(storage), false);
});

test('보안 폴더는 4자리 숫자 PIN·1자 짧은 비밀번호 등 길이 제한 없이 동작한다', async () => {
  const storage = memoryStorage();
  await createSecretVault('1234', { storage, iterations: 100000 });
  const added = await addSecretItems('1234', [], [{ url: 'https://pin.example.com', title: '핀 테스트' }], { storage, iterations: 100000 });
  assert.equal(added.added, 1);
  const unlocked = await unlockSecretVault('1234', { storage });
  assert.equal(unlocked.items[0].url, 'https://pin.example.com/');

  await changeSecretVaultPassword('1234', '7', { storage, iterations: 100000 });
  await assert.rejects(() => unlockSecretVault('1234', { storage }));
  const unlockedShort = await unlockSecretVault('7', { storage });
  assert.equal(unlockedShort.items[0].title, '핀 테스트');
});

test('카테고리 정제, 커스텀 병합, 로컬 자동 추천이 정확히 동작한다', () => {
  assert.equal(cleanCategoryName('  개발\n메모  '), '개발 메모');
  assert.throws(() => cleanCategoryName('a'.repeat(41)), /40자 이하/);
  assert.equal(suggestCategory('https://github.com/m2m0ryc1oud131/url-drawer'), '개발');
  assert.equal(suggestCategory('https://www.youtube.com/watch?v=123'), '영상 · 미디어');
  assert.equal(suggestCategory('https://chatgpt.com/c/abc'), 'AI · 도구');
  const merged = allCategories(['개발', '나만의 카테고리', '나만의 카테고리']);
  assert.ok(merged.some(c => c.name === '나만의 카테고리' && c.custom));
  assert.equal(merged.filter(c => c.name === '개발').length, 1);
});
