import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VAULT_APP,
  VAULT_CIPHER,
  VAULT_ITERATIONS,
  VAULT_KDF,
  decryptVaultPayload,
  encryptVaultPayload,
  isEncryptedVault,
  passwordStrength,
  validateVaultEnvelope,
} from '../src/crypto-vault.js';

test('AES-256-GCM 볼트는 백업·마이그레이션·동기화 페이로드를 왕복 암복호화한다', async () => {
  const sample = JSON.stringify({ app: 'url-drawer', schemaVersion: 1, records: [{ id: '1', url: 'https://example.com' }] });
  for (const purpose of ['backup', 'migration', 'sync']) {
    const encrypted = await encryptVaultPayload(sample, 'MyStrong#Pass2026!', { purpose, iterations: 100000 });
    assert.equal(encrypted.app, VAULT_APP);
    assert.equal(encrypted.cipher, VAULT_CIPHER);
    assert.equal(encrypted.kdf, VAULT_KDF);
    assert.equal(encrypted.purpose, purpose);
    assert.equal(isEncryptedVault(encrypted), true);
    assert.equal(isEncryptedVault(JSON.stringify(encrypted)), true);
    assert.ok(!encrypted.ciphertext.includes('example.com'));

    const decrypted = await decryptVaultPayload(JSON.stringify(encrypted), 'MyStrong#Pass2026!');
    assert.equal(decrypted.plaintext, sample);
    assert.equal(decrypted.purpose, purpose);
  }
});

test('기본 반복 횟수는 600,000회이며 같은 평문이라도 매번 다른 솔트와 IV를 사용한다', async () => {
  const a = await encryptVaultPayload('{"hello":"world"}', 'TestPassword!123');
  const b = await encryptVaultPayload('{"hello":"world"}', 'TestPassword!123');
  assert.equal(a.iterations, VAULT_ITERATIONS);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ciphertext, b.ciphertext);
});

test('틀린 비밀번호, 암호문 1바이트 변조, 헤더 용도 변조는 모두 복호화를 거부한다', async () => {
  const envelope = await encryptVaultPayload('{"secret":true}', 'CorrectHorse#99', { purpose: 'backup', iterations: 100000 });
  await assert.rejects(() => decryptVaultPayload(envelope, 'WrongPassword#99'), /비밀번호가 일치하지 않거나/);

  const rawCipher = Buffer.from(envelope.ciphertext, 'base64');
  rawCipher[0] ^= 0xff;
  const tamperedCipher = { ...envelope, ciphertext: rawCipher.toString('base64') };
  await assert.rejects(() => decryptVaultPayload(tamperedCipher, 'CorrectHorse#99'), /비밀번호가 일치하지 않거나/);

  const tamperedPurpose = { ...envelope, purpose: 'migration' };
  await assert.rejects(() => decryptVaultPayload(tamperedPurpose, 'CorrectHorse#99'), /비밀번호가 일치하지 않거나/);
});

test('빈 비밀번호와 손상된 볼트 형식을 차단하고 짧은 PIN·강도 평가가 정확하다', async () => {
  await assert.rejects(() => encryptVaultPayload('data', '', { iterations: 100000 }), /1자 이상/);
  const pinEnv = await encryptVaultPayload('{"pin":true}', '1234', { purpose: 'backup', iterations: 100000 });
  const pinOut = await decryptVaultPayload(pinEnv, '1234');
  assert.equal(pinOut.plaintext, '{"pin":true}');
  assert.throws(() => validateVaultEnvelope({ app: 'other' }), /형식이 올바르지 않습니다/);
  assert.equal(isEncryptedVault('{"app":"url-drawer","schemaVersion":1}'), false);
  assert.equal(passwordStrength('').score, 0);
  assert.equal(passwordStrength('1234').score, 1);
  assert.equal(passwordStrength('1234').label, '간편 암호');
  assert.equal(passwordStrength('abcdefgh').score, 2);
  assert.equal(passwordStrength('Abcd1234!@#$').score, 4);
});
