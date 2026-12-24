import { bookmarkDates, bookmarkTimestamp, urlInfo } from './core.js';
import { bookmarkMarkup } from './bookmark-html.js';

const READ_BYTES = 256 * 1024;
const BOOKMARK_HEADER = /^<!doctype\s+netscape-bookmark-file-1\s*>$/i;
const MAX_URL_LENGTH = 16384;
const MAX_TITLE_LENGTH = 200;
const MAX_PATH_LENGTH = 1000;

function bookmarkReader() {
  const rows = [], folders = [], folderPaths = [];
  const entities = document.createElement('template');
  let sawList = false, skipped = 0, label, templateDepth = 0;

  function decode(text, attribute = false) {
    if (!text.includes('&')) return text;
    // Decode HTML entities using only text or an escaped attribute in an inert template.
    const escaped = text.replaceAll('<', '&lt;');
    if (attribute) {
      entities.innerHTML = `<a href="${escaped.replaceAll('"', '&quot;')}"></a>`;
      return entities.content.firstChild.getAttribute('href');
    }
    entities.innerHTML = escaped;
    return entities.content.textContent;
  }

  function finishLabel() {
    if (!label) return;
    const { kind, rawText, attributes } = label;
    label = null;
    const folder = folders.at(-1);
    const title = decode(rawText).trim();
    const dates = bookmarkDates({
      sourceAddedAt: bookmarkTimestamp(decode(attributes.add_date || '', true)),
      sourceModifiedAt: bookmarkTimestamp(decode(attributes.last_modified || '', true))
    });
    if (kind === 'h3') {
      folder.nextFolder = { title: (title || '제목 없는 폴더').slice(0, MAX_TITLE_LENGTH), ...dates };
      return;
    }
    try {
      const { url, host } = urlInfo(decode(attributes.href ?? '', true));
      if (url.length > MAX_URL_LENGTH) { skipped++; return; }
      rows.push({ url, title: (title || host).slice(0, MAX_TITLE_LENGTH), sourcePath: folder.sourcePath, sourceFolders: folder.path, ...dates });
    } catch { skipped++; }
  }

  function onTag(name, closing, attributes) {
    if (name === 'template') { templateDepth = Math.max(0, templateDepth + (closing ? -1 : 1)); return; }
    if (templateDepth) return;
    const folder = folders.at(-1);
    if (name === 'dl') {
      finishLabel();
      if (closing) folders.pop();
      else {
        sawList = true;
        let path = folder?.path || [];
        const next = folder?.nextFolder;
        if (next) {
          const bookmarkOrdinal = folder.siblings.get(next.title) || 0;
          folder.siblings.set(next.title, bookmarkOrdinal + 1);
          path = [...path, { ...next, bookmarkOrdinal }];
          folderPaths.push(path);
        }
        if (folder) { folder.nextFolder = null; folder.inEntry = false; }
        const sourcePath = path.map(part => part.title).join(' / ').slice(0, MAX_PATH_LENGTH);
        folders.push({ path, sourcePath, nextFolder: null, inEntry: false, siblings: new Map() });
      }
    } else if (folder && (name === 'dt' || name === 'dd')) {
      finishLabel();
      folder.inEntry = name === 'dt' && !closing;
      if (folder.inEntry) folder.nextFolder = null;
    } else if (folder?.inEntry && (name === 'a' || name === 'h3')) {
      if (closing) {
        if (label?.kind === name) finishLabel();
      } else {
        finishLabel();
        label = { kind: name, attributes, rawText: '', capacity: 64 * MAX_TITLE_LENGTH };
      }
    }
  }

  function onText(text) {
    if (!label || templateDepth || label.rawText.length >= label.capacity) return;
    if (!label.rawText) text = text.trimStart();
    label.rawText += text.slice(0, label.capacity - label.rawText.length);
  }

  const scan = bookmarkMarkup(onTag, onText, 64 * MAX_URL_LENGTH);
  let header = '';
  return {
    feed(chunk, final = false) {
      if (header !== null) {
        const start = (header + chunk).trimStart();
        const end = start.indexOf('>');
        if (end < 0 && start.length < 128 && !final) { header = start; return; }
        if (end < 0 || !BOOKMARK_HEADER.test(start.slice(0, end + 1))) {
          throw new Error('북마크 관리자에서 내보낸 HTML 파일을 선택하세요.');
        }
        header = null;
        chunk = start.slice(end + 1);
      }
      scan(chunk, final);
    },
    result() {
      finishLabel();
      if (!sawList) throw new Error('북마크 목록을 찾을 수 없는 HTML 파일입니다.');
      return { rows, skipped, folderPaths };
    }
  };
}

export async function readBookmarkFile(file, { signal, onProgress } = {}) {
  const parser = bookmarkReader();
  let decoder;
  for (let offset = 0; offset < file.size; offset += READ_BYTES) {
    signal?.throwIfAborted();
    const end = Math.min(offset + READ_BYTES, file.size);
    const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer());
    signal?.throwIfAborted();
    if (!decoder) {
      const encoding = chunk[0] === 0xff && chunk[1] === 0xfe ? 'utf-16le'
        : chunk[0] === 0xfe && chunk[1] === 0xff ? 'utf-16be' : 'utf-8';
      decoder = new TextDecoder(encoding);
    }
    parser.feed(decoder.decode(chunk, { stream: true }));
    onProgress?.(end);
  }
  parser.feed(decoder?.decode() ?? '', true);
  return parser.result();
}
