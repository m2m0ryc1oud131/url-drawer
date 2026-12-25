/**
 * @fileoverview Authenticated encryption vault for URL Drawer backups, migrations,
 * and cloud-folder sync snapshots.
 *
 * Security design (FIPS 197 / NIST SP 800-38D / NIST SP 800-132 / OWASP 2024):
 * - Cipher: AES-256-GCM (256-bit key, 96-bit random IV, 128-bit GCM auth tag)
 * - KDF: PBKDF2-HMAC-SHA-256 with 600,000 iterations and 128-bit random salt
 * - AAD: binds envelope metadata (`app`, `version`, `purpose`, `kdf`, `iterations`, `cipher`, `salt`)
 *   so tampering with header metadata or ciphertext immediately invalidates decryption.
 */

export const VAULT_APP = 'url-drawer-vault';
export const VAULT_VERSION = 1;
export const VAULT_CIPHER = 'AES-256-GCM';
export const VAULT_KDF = 'PBKDF2-SHA-256';
export const VAULT_ITERATIONS = 600000;
export const MIN_VAULT_PASSPHRASE = 1;
export const RECOMMENDED_VAULT_PASSPHRASE = 12;

const VALID_PURPOSES = new Set(['backup', 'migration', 'sync', 'secret-vault', 'archive-sync']);
const BINARY_MAGIC = new Uint8Array([0x55, 0x44, 0x56, 0x31]); // 'UDV1'
const BINARY_KDF = 'PBKDF2-SHA-256+HKDF-SHA-256';
const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB per GCM frame
const MAX_BINARY_HEADER = 65536;
const MAX_VAULT_TEXT = 48 * 1024 * 1024; // allows 32MB plaintext + base64 overhead
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function bytesToBase64(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function randomBytes(length) {
  return crypto.getRandomValues(new Uint8Array(length));
}

function buildAdditionalData({ version, purpose, kdf, iterations, cipher, salt }) {
  return encoder.encode(JSON.stringify([VAULT_APP, version, purpose, kdf, iterations, cipher, salt]));
}

/**
 * Evaluates passphrase strength for live UI guidance.
 *
 * @param {string} passphrase
 * @returns {{ score: number, label: string, hint: string }}
 */
export function passwordStrength(passphrase, { minLength = MIN_VAULT_PASSPHRASE } = {}) {
  const value = typeof passphrase === 'string' ? passphrase : '';
  if (!value.length) {
    return {
      score: 0,
      label: '미입력',
      hint: minLength <= 1
        ? '원하는 비밀번호를 자유롭게 입력하세요 (길이 제한 없음 · PIN 가능).'
        : `최소 ${minLength}자 이상 비밀번호를 입력하세요.`,
    };
  }
  let score = 0;
  if (value.length >= 8) score++;
  if (value.length >= 12) score++;
  const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z0-9]/].filter(re => re.test(value)).length;
  if (variety >= 2) score++;
  if (variety >= 3 && value.length >= 12) score++;

  if (value.length < minLength) {
    return { score: 1, label: '너무 짧음', hint: `최소 ${minLength}자 이상 입력해야 암호화할 수 있습니다.` };
  }
  if (value.length < 8) {
    return { score: 1, label: '간편 암호', hint: '길이 제한 없이 바로 사용할 수 있습니다. (길게 입력할수록 보안이 더 강해집니다)' };
  }
  if (score <= 2) {
    return { score: 2, label: '보통', hint: '대소문자·숫자·특수문자를 섞으면 보안이 더 높아집니다.' };
  }
  if (score === 3) {
    return { score: 3, label: '안전', hint: 'PBKDF2 600,000회 + AES-256-GCM으로 강력하게 보호됩니다.' };
  }
  return { score: 4, label: '매우 안전', hint: '미 연방·국방부 표준급(AES-256-GCM) 보호 기준을 충족합니다.' };
}

/**
 * Detects whether a raw JSON string or parsed object is a URL Drawer encrypted vault.
 *
 * @param {string | Record<string, unknown> | null | undefined} input
 * @returns {boolean}
 */
export function isEncryptedVault(input) {
  if (!input) return false;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed.startsWith('{') || !trimmed.includes(`"${VAULT_APP}"`)) return false;
    try {
      const parsed = JSON.parse(trimmed);
      return parsed?.app === VAULT_APP;
    } catch {
      return false;
    }
  }
  return typeof input === 'object' && !Array.isArray(input) && input.app === VAULT_APP;
}

/**
 * Validates an encrypted vault envelope structure before decryption or disk storage.
 *
 * @param {unknown} envelope
 * @returns {Record<string, any>}
 */
export function validateVaultEnvelope(envelope) {
  let obj = envelope;
  if (typeof envelope === 'string') {
    if (envelope.length > MAX_VAULT_TEXT) {
      throw new Error('암호화 파일 크기 상한을 초과했습니다.');
    }
    try {
      obj = JSON.parse(envelope);
    } catch {
      throw new Error('손상된 암호화 파일입니다. JSON을 읽을 수 없습니다.');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('암호화 볼트 형식이 올바르지 않습니다.');
  }
  if (
    obj.app !== VAULT_APP ||
    obj.version !== VAULT_VERSION ||
    !VALID_PURPOSES.has(obj.purpose) ||
    obj.cipher !== VAULT_CIPHER ||
    obj.kdf !== VAULT_KDF ||
    !Number.isInteger(obj.iterations) ||
    obj.iterations < 100000 ||
    obj.iterations > 2000000 ||
    typeof obj.salt !== 'string' ||
    obj.salt.length !== 24 ||
    typeof obj.iv !== 'string' ||
    obj.iv.length !== 16 ||
    typeof obj.ciphertext !== 'string' ||
    obj.ciphertext.length < 24 ||
    obj.ciphertext.length > MAX_VAULT_TEXT
  ) {
    throw new Error('URL 서랍 AES-256-GCM 암호화 볼트 형식이 올바르지 않습니다.');
  }
  return obj;
}

async function deriveAes256Key(passphrase, saltBytes, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: saltBytes },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Encrypts a UTF-8 JSON payload string using AES-256-GCM + PBKDF2-HMAC-SHA-256.
 *
 * @param {string} plaintext
 * @param {string} passphrase
 * @param {{ purpose?: 'backup' | 'migration' | 'sync', iterations?: number }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function encryptVaultPayload(plaintext, passphrase, { purpose = 'backup', iterations = VAULT_ITERATIONS, minLength } = {}) {
  if (typeof plaintext !== 'string' || !plaintext.length) {
    throw new Error('암호화할 데이터가 비어 있습니다.');
  }
  if (!VALID_PURPOSES.has(purpose)) {
    throw new Error('지원하지 않는 암호화 용도입니다.');
  }
  const requiredMin = Number.isInteger(minLength) && minLength >= 1
    ? minLength
    : (purpose === 'secret-vault' ? 1 : MIN_VAULT_PASSPHRASE);
  if (
    typeof passphrase !== 'string' ||
    passphrase.length < requiredMin ||
    passphrase.length > 512 ||
    (requiredMin > 1 && !passphrase.trim())
  ) {
    throw new Error(
      requiredMin <= 1
        ? '비밀번호를 1자 이상 512자 이하로 입력하세요.'
        : `비밀번호는 공백 제외 ${requiredMin}자 이상 512자 이하로 입력하세요.`,
    );
  }
  const saltBytes = randomBytes(16);
  const ivBytes = randomBytes(12);
  const salt = bytesToBase64(saltBytes);
  const iv = bytesToBase64(ivBytes);
  const key = await deriveAes256Key(passphrase, saltBytes, iterations);
  const aad = buildAdditionalData({
    version: VAULT_VERSION,
    purpose,
    kdf: VAULT_KDF,
    iterations,
    cipher: VAULT_CIPHER,
    salt,
  });
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBytes, additionalData: aad },
    key,
    encoder.encode(plaintext),
  );
  return {
    app: VAULT_APP,
    version: VAULT_VERSION,
    purpose,
    cipher: VAULT_CIPHER,
    kdf: VAULT_KDF,
    iterations,
    createdAt: new Date().toISOString(),
    salt,
    iv,
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
  };
}

/**
 * Decrypts and verifies a URL Drawer encrypted vault envelope.
 *
 * @param {string | Record<string, any>} input
 * @param {string} passphrase
 * @returns {Promise<{ plaintext: string, purpose: string, createdAt: string, iterations: number }>}
 */
export async function decryptVaultPayload(input, passphrase) {
  const envelope = validateVaultEnvelope(input);
  if (typeof passphrase !== 'string' || !passphrase.length || passphrase.length > 512) {
    throw new Error('복호화 비밀번호를 입력하세요.');
  }
  let saltBytes;
  let ivBytes;
  let cipherBytes;
  try {
    saltBytes = base64ToBytes(envelope.salt);
    ivBytes = base64ToBytes(envelope.iv);
    cipherBytes = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new Error('암호화 파일 인코딩이 손상되었습니다.');
  }
  if (saltBytes.length !== 16 || ivBytes.length !== 12 || cipherBytes.length < 16) {
    throw new Error('암호화 파일 헤더가 올바르지 않습니다.');
  }
  const key = await deriveAes256Key(passphrase, saltBytes, envelope.iterations);
  const aad = buildAdditionalData(envelope);
  try {
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivBytes, additionalData: aad },
      key,
      cipherBytes,
    );
    return {
      plaintext: decoder.decode(plainBuffer),
      purpose: envelope.purpose,
      createdAt: String(envelope.createdAt || ''),
      iterations: envelope.iterations,
    };
  } catch {
    throw new Error('비밀번호가 일치하지 않거나 암호화 파일이 변조·손상되었습니다.');
  }
}

function xorChunkIv(baseIv, chunkIndex) {
  const iv = new Uint8Array(baseIv);
  const view = new DataView(iv.buffer, iv.byteOffset, iv.byteLength);
  const tail = view.getUint32(8, false);
  view.setUint32(8, (tail ^ (chunkIndex >>> 0)) >>> 0, false);
  return iv;
}

function buildChunkAad(headerBytes, chunkIndex, isFinal) {
  const suffix = encoder.encode(`|${chunkIndex}|${isFinal ? '1' : '0'}`);
  const out = new Uint8Array(headerBytes.byteLength + suffix.byteLength);
  out.set(headerBytes, 0);
  out.set(suffix, headerBytes.byteLength);
  return out;
}

async function deriveMasterHkdfKey(passphrase, saltBytes, iterations) {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const masterBits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: saltBytes },
    keyMaterial,
    256,
  );
  return crypto.subtle.importKey('raw', masterBits, 'HKDF', false, ['deriveKey']);
}

async function deriveEntryAes256Key(hkdfKey, entrySaltBytes, entryId) {
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: entrySaltBytes,
      info: encoder.encode(`url-drawer-entry:${entryId}`),
    },
    hkdfKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/**
 * Derives a reusable PBKDF2-SHA-256 -> HKDF-SHA-256 master key session once
 * so multi-file encrypted archive sync runs 600,000-iteration PBKDF2 only once
 * while still deriving a unique random-salted AES-256-GCM key per archive file.
 *
 * @param {string} passphrase
 * @param {{ iterations?: number, masterSalt?: string }} [options]
 */
export async function createVaultKeySession(passphrase, { iterations = VAULT_ITERATIONS, masterSalt } = {}) {
  if (typeof passphrase !== 'string' || passphrase.length < MIN_VAULT_PASSPHRASE || passphrase.length > 512) {
    throw new Error('비밀번호를 1자 이상 512자 이하로 입력하세요.');
  }
  const saltBytes = masterSalt ? base64ToBytes(masterSalt) : randomBytes(16);
  if (saltBytes.byteLength !== 16) throw new Error('마스터 솔트 길이가 올바르지 않습니다.');
  const hkdfKey = await deriveMasterHkdfKey(passphrase, saltBytes, iterations);
  return {
    passphrase,
    masterSalt: bytesToBase64(saltBytes),
    iterations,
    hkdfKey,
  };
}

/**
 * Validates and extracts the authenticated header from a UDV1 binary vault.
 *
 * @param {Uint8Array} vaultBytes
 */
export function inspectVaultBytesHeader(vaultBytes) {
  if (!(vaultBytes instanceof Uint8Array) || vaultBytes.byteLength < 12) {
    throw new Error('손상된 바이너리 암호화 파일입니다.');
  }
  for (let i = 0; i < 4; i++) {
    if (vaultBytes[i] !== BINARY_MAGIC[i]) {
      throw new Error('URL 서랍 바이너리 암호화 볼트(UDV1) 형식이 아닙니다.');
    }
  }
  const view = new DataView(vaultBytes.buffer, vaultBytes.byteOffset, vaultBytes.byteLength);
  const headerLen = view.getUint32(4, true);
  if (headerLen < 20 || headerLen > MAX_BINARY_HEADER || 8 + headerLen > vaultBytes.byteLength) {
    throw new Error('암호화 헤더 크기가 올바르지 않습니다.');
  }
  const headerBytes = vaultBytes.subarray(8, 8 + headerLen);
  let header;
  try {
    header = JSON.parse(decoder.decode(headerBytes));
  } catch {
    throw new Error('암호화 헤더 JSON이 손상되었습니다.');
  }
  if (
    !header ||
    header.app !== VAULT_APP ||
    header.version !== VAULT_VERSION ||
    header.format !== 'binary-chunked' ||
    !VALID_PURPOSES.has(header.purpose) ||
    header.cipher !== VAULT_CIPHER ||
    header.kdf !== BINARY_KDF ||
    !Number.isInteger(header.iterations) ||
    header.iterations < 100000 ||
    header.iterations > 2000000 ||
    typeof header.masterSalt !== 'string' || header.masterSalt.length !== 24 ||
    typeof header.entrySalt !== 'string' || header.entrySalt.length !== 24 ||
    typeof header.iv !== 'string' || header.iv.length !== 16 ||
    !Number.isInteger(header.chunkSize) || header.chunkSize < 4096 || header.chunkSize > 16 * 1024 * 1024 ||
    typeof header.entryId !== 'string' || !header.entryId || header.entryId.length > 120
  ) {
    throw new Error('바이너리 암호화 헤더 필드가 올바르지 않습니다.');
  }
  return { header, headerBytes, bodyOffset: 8 + headerLen };
}

/**
 * Encrypts binary bytes into a self-contained chunked AES-256-GCM UDV1 container.
 *
 * @param {Uint8Array} plainBytes
 * @param {string | { hkdfKey: CryptoKey, masterSalt: string, iterations: number }} passphraseOrSession
 * @param {{ purpose?: 'archive-sync' | 'backup' | 'sync', entryId?: string, iterations?: number, chunkSize?: number }} [options]
 * @returns {Promise<Uint8Array>}
 */
export async function encryptVaultBytes(
  plainBytes,
  passphraseOrSession,
  { purpose = 'archive-sync', entryId = 'blob', iterations = VAULT_ITERATIONS, chunkSize = DEFAULT_CHUNK_SIZE } = {},
) {
  if (!(plainBytes instanceof Uint8Array)) throw new Error('암호화할 바이너리 데이터가 올바르지 않습니다.');
  if (!VALID_PURPOSES.has(purpose)) throw new Error('지원하지 않는 암호화 용도입니다.');
  const safeEntryId = String(entryId || 'blob').slice(0, 120);
  const safeChunkSize = Math.max(4096, Math.min(16 * 1024 * 1024, Math.floor(chunkSize)));

  const session = typeof passphraseOrSession === 'string'
    ? await createVaultKeySession(passphraseOrSession, { iterations })
    : passphraseOrSession;
  if (!session?.hkdfKey || !session.masterSalt) {
    throw new Error('암호화 키 세션이 올바르지 않습니다.');
  }

  const entrySaltBytes = randomBytes(16);
  const baseIvBytes = randomBytes(12);
  const entryKey = await deriveEntryAes256Key(session.hkdfKey, entrySaltBytes, safeEntryId);

  const header = {
    app: VAULT_APP,
    version: VAULT_VERSION,
    format: 'binary-chunked',
    purpose,
    cipher: VAULT_CIPHER,
    kdf: BINARY_KDF,
    iterations: session.iterations,
    masterSalt: session.masterSalt,
    entrySalt: bytesToBase64(entrySaltBytes),
    iv: bytesToBase64(baseIvBytes),
    chunkSize: safeChunkSize,
    entryId: safeEntryId,
    createdAt: new Date().toISOString(),
  };
  const headerBytes = encoder.encode(JSON.stringify(header));
  const frames = [];
  let totalBodyBytes = 0;
  const chunkCount = Math.max(1, Math.ceil(plainBytes.byteLength / safeChunkSize));

  for (let index = 0; index < chunkCount; index++) {
    const start = index * safeChunkSize;
    const end = Math.min(plainBytes.byteLength, start + safeChunkSize);
    const slice = plainBytes.subarray(start, end);
    const isFinal = index === chunkCount - 1;
    const iv = xorChunkIv(baseIvBytes, index);
    const aad = buildChunkAad(headerBytes, index, isFinal);
    const cipherBuf = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: aad },
      entryKey,
      slice,
    ));
    frames.push(cipherBuf);
    totalBodyBytes += 4 + cipherBuf.byteLength;
  }

  const out = new Uint8Array(8 + headerBytes.byteLength + totalBodyBytes);
  out.set(BINARY_MAGIC, 0);
  const outView = new DataView(out.buffer);
  outView.setUint32(4, headerBytes.byteLength, true);
  out.set(headerBytes, 8);
  let offset = 8 + headerBytes.byteLength;
  for (const frame of frames) {
    outView.setUint32(offset, frame.byteLength, true);
    offset += 4;
    out.set(frame, offset);
    offset += frame.byteLength;
  }
  return out;
}

/**
 * Decrypts and authenticates a UDV1 chunked AES-256-GCM binary container.
 *
 * @param {Uint8Array} vaultBytes
 * @param {string | { passphrase?: string, hkdfKey: CryptoKey, masterSalt: string, iterations: number }} passphraseOrSession
 * @returns {Promise<{ bytes: Uint8Array, header: Record<string, any> }>}
 */
export async function decryptVaultBytes(vaultBytes, passphraseOrSession) {
  const { header, headerBytes, bodyOffset } = inspectVaultBytesHeader(vaultBytes);
  let hkdfKey;
  if (
    typeof passphraseOrSession === 'object' &&
    passphraseOrSession?.hkdfKey &&
    passphraseOrSession.masterSalt === header.masterSalt &&
    passphraseOrSession.iterations === header.iterations
  ) {
    hkdfKey = passphraseOrSession.hkdfKey;
  } else {
    const pass = typeof passphraseOrSession === 'string' ? passphraseOrSession : passphraseOrSession?.passphrase;
    if (typeof pass !== 'string' || !pass.length || pass.length > 512) {
      throw new Error('복호화 비밀번호를 입력하세요.');
    }
    const masterSaltBytes = base64ToBytes(header.masterSalt);
    if (masterSaltBytes.byteLength !== 16) throw new Error('암호화 솔트가 손상되었습니다.');
    hkdfKey = await deriveMasterHkdfKey(pass, masterSaltBytes, header.iterations);
  }

  const entrySaltBytes = base64ToBytes(header.entrySalt);
  const baseIvBytes = base64ToBytes(header.iv);
  if (entrySaltBytes.byteLength !== 16 || baseIvBytes.byteLength !== 12) {
    throw new Error('암호화 헤더 파라미터가 손상되었습니다.');
  }
  const entryKey = await deriveEntryAes256Key(hkdfKey, entrySaltBytes, header.entryId);

  const view = new DataView(vaultBytes.buffer, vaultBytes.byteOffset, vaultBytes.byteLength);
  const chunks = [];
  let offset = bodyOffset;
  let index = 0;
  let totalPlain = 0;

  while (offset < vaultBytes.byteLength) {
    if (offset + 4 > vaultBytes.byteLength) {
      throw new Error('암호화 파일이 중간에 잘렸거나 손상되었습니다.');
    }
    const frameLen = view.getUint32(offset, true);
    offset += 4;
    if (frameLen < 16 || offset + frameLen > vaultBytes.byteLength) {
      throw new Error('암호화 프레임 크기가 올바르지 않거나 파일이 손상되었습니다.');
    }
    const frame = vaultBytes.subarray(offset, offset + frameLen);
    offset += frameLen;
    const isFinal = offset === vaultBytes.byteLength;
    const iv = xorChunkIv(baseIvBytes, index);
    const aad = buildChunkAad(headerBytes, index, isFinal);
    try {
      const plain = new Uint8Array(await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv, additionalData: aad },
        entryKey,
        frame,
      ));
      chunks.push(plain);
      totalPlain += plain.byteLength;
    } catch {
      throw new Error('비밀번호가 일치하지 않거나 암호화 아카이브 파일이 변조·손상되었습니다.');
    }
    index++;
  }

  if (index === 0) throw new Error('암호화 파일 본문이 비어 있습니다.');
  const result = new Uint8Array(totalPlain);
  let pos = 0;
  for (const chunk of chunks) {
    result.set(chunk, pos);
    pos += chunk.byteLength;
  }
  return { bytes: result, header };
}
