import { ARCHIVE_LIMITS, saveArchive } from './archive.js';
import { archiveDirectory, libraryConfig, libraryPermission, openLibraryCapture } from './archive-library.js';
import { DirectoryWriter } from './directory-writer.js';
import { archiveLockName, requestRegularDrawer } from './private-drawer-bridge.js';

// The split profiles share extension session storage. Only small, in-flight
// chunks cross the bridge; all network requests still run in the source profile.
const chunkSize = 256 * 1024;
const lease = 25000;
const archiveId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const standardFiles = new Map([
  ['index.html', ARCHIVE_LIMITS.html],
  ['archive-report.json', ARCHIVE_LIMITS.report],
  ['READ-ME.txt', ARCHIVE_LIMITS.report],
  ['page.mhtml', ARCHIVE_LIMITS.mhtml],
]);
const requiredFiles = ['index.html', 'archive-report.json', 'READ-ME.txt'];

export async function regularArchiveReady(config) {
  return Boolean(await libraryPermission(config).catch(() => null));
}

function encode(bytes) {
  let characters = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    characters += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(characters);
}

class RegularArchiveWriter {
  offset = 0;
  pendingBytes = 0;
  constructor(send) { this.send = send; }

  async add(path, stream, { signal, limit, onChunk } = {}) {
    signal?.throwIfAborted();
    const reader = stream.getReader();
    const cancelRead = () => { void reader.cancel(signal.reason).catch(() => {}); };
    signal?.addEventListener('abort', cancelRead, { once: true });
    let size = 0, opened = false;
    try {
      // Receive the open acknowledgement even on cancellation, so we can
      // release the regular writer before another file starts.
      await this.send('fileOpen', { path, limit });
      opened = true;
      for (;;) {
        signal?.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        for (let offset = 0; offset < value.length; offset += chunkSize) {
          const part = value.subarray(offset, offset + chunkSize);
          await this.send('fileWrite', { path, chunk: encode(part) }, signal);
          size += part.length;
          this.pendingBytes += part.length;
          onChunk?.(size);
        }
      }
      signal?.throwIfAborted();
      const result = await this.send('fileClose', { path }, signal);
      this.offset += result.size;
      return result;
    } catch (error) {
      if (opened) await this.send('fileAbort', { path }).catch(() => {});
      throw error;
    } finally {
      this.pendingBytes -= size;
      signal?.removeEventListener('abort', cancelRead);
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
  text(path, text, options) { return this.add(path, new Blob([text]).stream(), options); }
  async finish() { return this.offset; }
  async abort() { /* The outer capture releases the regular folder. */ }
}

export async function saveUsingRegularLibrary(plan, options = {}) {
  const id = crypto.randomUUID();
  const send = async (operation, data, signal) => {
    try {
      return await requestRegularDrawer('archiveOutput', { ...data, id, operation }, {
        signal, timeout: operation === 'commit' ? 300000 : undefined,
      });
    }
    catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (error.name === 'Error' && /일반 서랍에서 응답/.test(error.message)) error.name = 'ArchiveWriteError';
      throw error;
    }
  };
  let heartbeat, committed = false;
  try {
    options.signal?.throwIfAborted();
    await send('begin');
    options.signal?.throwIfAborted();
    heartbeat = setInterval(() => void send('ping').catch(() => {}), 7000);
    const report = await saveArchive(plan, null, { ...options, writer: new RegularArchiveWriter(send) });
    const entry = await send('commit', {
      title: report.title, url: plan.url, memo: options.memo,
      saved: report.saved, failed: report.failed, excluded: report.excluded.length,
    }, options.signal);
    committed = true;
    return { ...report, entry };
  } finally {
    clearInterval(heartbeat);
    if (!committed) await send('abort').catch(() => {});
  }
}

const jobs = new Map();

async function discard(job) {
  clearTimeout(job.timer);
  job.controller.abort();
  if (job.committing) return;
  jobs.delete(job.id);
  await Promise.allSettled([...job.open.values()].map(async file => {
    await file.writable.abort().catch(() => {});
    await file.result;
  }));
  await job.capture?.discard();
}

export async function writeRegularArchive({ id, operation, path, limit, chunk, ...details } = {}) {
  if (!archiveId.test(id)) throw new Error('보관 요청이 올바르지 않습니다.');
  if (operation === 'begin') {
    if (jobs.has(id) || jobs.size >= 2) throw new Error('보관 작업이 진행 중이에요. 완료 후 다시 시도하세요.');
    const job = { id, controller: new AbortController(), open: new Map(), saved: new Set() };
    jobs.set(id, job);
    job.renew = () => {
      clearTimeout(job.timer);
      job.timer = setTimeout(() => void discard(job), lease);
    };
    try {
      const config = await libraryConfig();
      if (!await regularArchiveReady(config)) throw new Error('일반 창의 URL 서랍에서 보관 폴더 접근을 허용한 뒤 다시 시도하세요.');
      job.capture = await openLibraryCapture(config);
      job.controller.signal.throwIfAborted();
      job.writer = new DirectoryWriter(job.capture.directory);
      job.renew();
      return true;
    } catch (error) {
      await discard(job);
      throw error;
    }
  }
  const job = jobs.get(id);
  if (operation === 'abort') {
    if (job) await discard(job);
    return true;
  }
  if (!job?.writer || job.controller.signal.aborted) throw Object.assign(new Error('일반 보관 폴더와의 연결이 끊겼어요. 다시 보관하세요.'), { name: 'ArchiveWriteError' });
  job.renew();
  if (operation === 'ping') return true;
  if (job.committing) throw new Error('보관을 마무리하는 중입니다.');
  if (operation === 'commit') {
    if (job.open.size || requiredFiles.some(name => !job.saved.has(name))) throw new Error('필수 보관 파일을 모두 받지 못했어요.');
    for (const count of [details.saved, details.failed, details.excluded]) {
      if (!Number.isSafeInteger(count) || count < 0) throw new Error('보관 결과가 올바르지 않습니다.');
    }
    job.committing = true;
    try {
      const totalBytes = await job.writer.finish();
      const { signal } = job.controller;
      return await navigator.locks.request(archiveLockName, { signal }, () => job.capture.publish({ ...details, totalBytes }, signal));
    } finally {
      job.committing = false;
      await discard(job);
    }
  }
  const max = standardFiles.get(path) ?? (/^assets\/[0-9]{4}\.[a-z0-9]{1,16}$/.test(path) ? ARCHIVE_LIMITS.media : 0);
  if (!max) throw new Error('파일 경로가 올바르지 않습니다.');
  if (operation === 'fileOpen') {
    if (job.open.size >= 6 || job.open.has(path) || (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0))) {
      throw new Error('파일 경로나 개수 제한을 확인하세요.');
    }
    const stream = new TransformStream(), writable = stream.writable.getWriter();
    const result = job.writer.add(path, stream.readable, {
      signal: job.controller.signal, limit: Math.min(max, limit ?? max),
    }).then(value => ({ value }), error => {
      void writable.abort(error).catch(() => {});
      return { error };
    });
    job.open.set(path, { writable, result });
    return true;
  }
  const file = job.open.get(path);
  if (!file) {
    if (operation === 'fileAbort') return true;
    throw new Error('파일 경로가 열려 있지 않습니다.');
  }
  if (operation === 'fileWrite') {
    if (typeof chunk !== 'string' || chunk.length > Math.ceil(chunkSize / 3) * 4) throw new Error('보관 파일 조각 크기 제한 초과');
    const bytes = Uint8Array.from(atob(chunk), char => char.charCodeAt(0));
    if (!bytes.length || bytes.length > chunkSize) throw new Error('보관 파일 조각 크기 제한 초과');
    try { await file.writable.write(bytes); } catch (error) { throw (await file.result).error || error; }
    return true;
  }
  try {
    if (operation === 'fileAbort') {
      await file.writable.abort().catch(() => {});
      await file.result;
      return true;
    }
    if (operation !== 'fileClose') throw new Error('지원하지 않는 파일 작업입니다.');
    await file.writable.close().catch(() => {});
    const { value, error } = await file.result;
    if (error) throw error;
    job.saved.add(path);
    return value;
  } finally {
    job.open.delete(path);
  }
}

export async function openRegularArchive(id, folder = false) {
  if (id !== undefined) {
    if (!archiveId.test(id)) throw new Error('보관본 주소가 올바르지 않습니다.');
    await archiveDirectory(id);
  }
  const url = chrome.runtime.getURL(id ? `archive-viewer.html?id=${id}` :
    `manager.html?view=archive${folder ? '&panel=folder' : ''}`);
  const windows = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const window = windows.find(item => !item.incognito);
  if (!window) await chrome.windows.create({ url, incognito: false });
  else {
    await chrome.tabs.create({ windowId: window.id, url, active: true });
    await chrome.windows.update(window.id, { focused: true });
  }
  return true;
}
