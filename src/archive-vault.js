const app = 'url-drawer-archive-passwords';
export const passwordFileVersion = 2;
const iterations = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const validId = id => /^[a-f0-9-]{36}$/.test(id);
const maxEntries = 2000;
const maxAccounts = 30;
const maxPlaintext = 5 * 1024 ** 2;

function encode(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(binary);
}

const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const random = length => crypto.getRandomValues(new Uint8Array(length));
const additionalData = (version, salt, ids) => encoder.encode(JSON.stringify([app,version,iterations,salt,ids]));
const nameKey = name => name.normalize('NFC').toLowerCase();
export const legacyPasswordRecord = (id, secret) => ({ id, name: '기본 비밀번호', secret });

export function passwordRecord(id, name, secret) {
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!validId(id) || !cleanName || cleanName.length > 100 || /[\r\n]/u.test(cleanName) ||
      typeof secret !== 'string' || !secret.length || secret.length > 500) {
    throw new Error('이름은 100자, 비밀번호는 500자 이내로 입력하세요.');
  }
  return { id, name: cleanName, secret };
}

function validateRecords(records) {
  if (!Array.isArray(records) || !records.length || records.length > maxAccounts) throw new Error('보관본마다 비밀번호를 최대 30개 저장할 수 있습니다.');
  const ids = new Set(), names = new Set();
  for (const value of records) {
    const {id,name} = passwordRecord(value?.id,value?.name,value?.secret);
    const key = nameKey(name);
    if (ids.has(id) || names.has(key)) throw new Error('이 보관본에 같은 이름의 비밀번호가 있습니다.');
    ids.add(id);
    names.add(key);
  }
}

export function passwordFileIds(file) {
  if (!file || file.app !== app || ![1,passwordFileVersion].includes(file.version) || file.iterations !== iterations ||
      typeof file.salt !== 'string' || typeof file.iv !== 'string' || typeof file.ciphertext !== 'string' ||
      file.salt.length !== 24 || file.iv.length !== 16 || file.ciphertext.length < 24 || file.ciphertext.length > 8 * 1024 ** 2 ||
      !Array.isArray(file.ids) || file.ids.length > maxEntries || file.ids.some((id,index)=>!validId(id) || (index > 0 && id <= file.ids[index-1]))) {
    throw new Error('아카이브 비밀번호 파일 형식이 올바르지 않습니다.');
  }
  return file.ids;
}

export async function deriveArchiveKey(passphrase, file) {
  if (typeof passphrase !== 'string' || !passphrase.length || passphrase.length > 512 ||
      (!file && (passphrase.length < 12 || !passphrase.trim()))) {
    throw new Error('새 마스터 비밀번호는 12자 이상으로 입력하세요.');
  }
  if (file) passwordFileIds(file);
  const salt = file?.salt ?? encode(random(16));
  const saltBytes = decode(salt);
  if (saltBytes.length !== 16) throw new Error('아카이브 비밀번호 파일의 솔트가 올바르지 않습니다.');
  const material = await crypto.subtle.importKey('raw',encoder.encode(passphrase),'PBKDF2',false,['deriveKey']);
  const key = await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',iterations,salt:saltBytes},material,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  return {key,salt};
}

export async function encryptArchivePasswords(credentials, values) {
  const ids = Object.keys(values).sort();
  if (ids.length > maxEntries || ids.some(id=>!validId(id))) {
    throw new Error('아카이브 비밀번호 항목이 올바르지 않습니다.');
  }
  for (const id of ids) validateRecords(values[id]);
  const bytes = encoder.encode(JSON.stringify(values));
  if (bytes.length > maxPlaintext) throw new Error('비밀번호 금고 크기 제한에 도달했습니다.');
  const iv = random(12);
  const {key,salt} = credentials;
  const cipher = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:additionalData(passwordFileVersion,salt,ids)},key,bytes);
  return {app,version:passwordFileVersion,iterations,salt,iv:encode(iv),ids,ciphertext:encode(new Uint8Array(cipher))};
}

export async function decryptArchivePasswords(credentials, file) {
  const ids = passwordFileIds(file);
  if (credentials.salt !== file.salt) throw new Error('다른 비밀번호 금고입니다. 다시 잠금을 해제하세요.');
  let values;
  try {
    const plaintext = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(file.iv),additionalData:additionalData(file.version,file.salt,ids)},
      credentials.key,decode(file.ciphertext));
    values = JSON.parse(decoder.decode(plaintext));
  } catch { throw new Error('마스터 비밀번호가 일치하지 않거나 비밀번호 파일이 손상되었습니다.'); }
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length !== ids.length ||
      ids.some(id=>!Object.hasOwn(values,id))) {
    throw new Error('복호화한 비밀번호 목록이 올바르지 않습니다.');
  }
  for (const id of ids) {
    if (file.version === 1) values[id] = [legacyPasswordRecord(id,values[id])];
    validateRecords(values[id]);
  }
  return values;
}
