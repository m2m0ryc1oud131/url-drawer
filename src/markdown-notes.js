import { withLibraryFolder } from './archive-library.js';

const folderName = 'notes';
const maxBytes = 1024 * 1024;
const encoding = new TextEncoder();
const reserved = /^(?:con|prn|aux|nul|(?:com|lpt)[1-9¹²³])(?:\.|$)/i;

export function markdownFilename(title) {
  const base = title.trim().normalize('NFC').replace(/\.md$/i, '').trim();
  if (!base || base.length > 100 || /[<>:"/\\|?*\u0000-\u001f]/.test(base) ||
      /\.$/.test(base) || base.startsWith('.') || reserved.test(base)) {
    throw new Error('100자 이내의 메모 이름을 입력하세요. 특수문자와 예약된 파일 이름은 사용할 수 없어요.');
  }
  return base + '.md';
}

function notesFolder(root, create = false) {
  return root.getDirectoryHandle(folderName, { create }).catch(error => {
    if (!create && error.name === 'NotFoundError') return null;
    throw error;
  });
}

async function snapshot(handle) {
  const file = await handle.getFile();
  if (file.size > maxBytes) throw new Error('1MB 이하의 마크다운 파일을 열 수 있어요.');
  const data = await file.arrayBuffer();
  const version = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).join(',');
  return { name: handle.name, text: new TextDecoder().decode(data), version };
}

async function existingNote(root, name) {
  if (typeof name !== 'string' || !/\.md$/i.test(name) || /[/\\]/.test(name)) throw new Error('마크다운 파일 이름이 올바르지 않아요.');
  const folder = await notesFolder(root);
  if (!folder) throw new Error('메모 파일을 찾을 수 없어요. 목록을 새로고침하세요.');
  return { folder, handle: await folder.getFileHandle(name) };
}

export function listMarkdownNotes(config) {
  return withLibraryFolder(config, async root => {
    const folder = await notesFolder(root), names = [];
    if (folder) {
      for await (const [name, handle] of folder.entries()) {
        if (handle.kind === 'file' && /\.md$/i.test(name)) names.push(name);
      }
    }
    return names.sort((a, b) => a.localeCompare(b, 'ko', { numeric: true }));
  });
}

export function readMarkdownNote(config, name) {
  return withLibraryFolder(config, async root => snapshot((await existingNote(root, name)).handle));
}

async function checkVersion(handle, expected) {
  if ((await snapshot(handle)).version !== expected) throw new Error('다른 화면이나 앱에서 메모를 수정했어요. 최신 파일을 다시 연 뒤 저장하거나 삭제하세요.');
}

export function saveMarkdownNote(config, { title, name, version, text }) {
  const data = encoding.encode(text);
  if (data.byteLength > maxBytes) throw new Error('메모 한 개는 1MB까지 저장할 수 있어요.');
  return withLibraryFolder(config, async root => {
    let handle, folder;
    if (name) {
      ({ handle } = await existingNote(root, name));
      await checkVersion(handle, version);
    } else {
      name = markdownFilename(title);
      folder = await notesFolder(root, true);
      // Check the displayed names as well, for the same behavior on case-sensitive disks.
      for await (const entry of folder.keys()) {
        if (entry.normalize('NFC').toLowerCase() === name.toLowerCase()) throw new Error('같은 이름의 메모가 이미 있어요.');
      }
      handle = await folder.getFileHandle(name, { create: true });
      const blank = await snapshot(handle);
      if (blank.text) throw new Error('같은 이름의 메모가 이미 있어요.');
      version = blank.version;
    }
    let writer;
    try {
      writer = await handle.createWritable();
      await writer.write(data);
      await checkVersion(handle, version);
      await writer.close();
    } catch (error) {
      await writer?.abort().catch(() => {});
      if (folder && (await handle.getFile().catch(() => null))?.size === 0) await folder.removeEntry(name).catch(() => {});
      throw error;
    }
    return snapshot(handle);
  });
}

export function deleteMarkdownNote(config, { name, version }) {
  return withLibraryFolder(config, async root => {
    const { folder, handle } = await existingNote(root, name);
    await checkVersion(handle, version);
    await folder.removeEntry(name);
  });
}
