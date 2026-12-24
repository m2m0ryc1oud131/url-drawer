import { urlInfo, tabAddress } from './core.js';
import { localConfig, storeLocalConfig } from './local-backup.js';

export const noteName = '최근 닫은 탭.txt';
export const folderKey = 'closed-tab-note-directory';
const stateKey = 'closed-tab-note-state';
const prefix = 'closedNoteTab:';
const retryAlarm = 'closed-tab-note-write';

function webAddress(value) {
  try { return urlInfo(value).url; } catch { return ''; }
}

export async function validateNoteFolder(handle) {
  if (!handle || await handle.queryPermission({mode:'readwrite'}) !== 'granted') {
    throw new Error('기록 폴더에 쓰기 권한이 필요합니다.');
  }
  try {
    await handle.getFileHandle('manifest.json');
  } catch (error) {
    if (error.name === 'NotFoundError') return;
    throw error;
  }
  throw new Error('확장 프로그램과 분리된 기록 폴더를 선택하세요.');
}

// Read one chunk at a time. Keep only the URLs in this batch, not a copy of the log.
export async function appendClosedUrls(handle, urls) {
  const remaining = new Set(urls.map(webAddress).filter(Boolean));
  const fileHandle = await handle.getFileHandle(noteName, {create:true});
  const file = await fileHandle.getFile();
  let tail = '', longLine = false;
  const reader = file.stream().pipeThrough(new TextDecoderStream('utf-8', {fatal:true})).getReader();
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      const lines = (tail + value).split('\n');
      tail = lines.pop();
      for (const line of lines) {
        if (!longLine) remaining.delete(webAddress(line));
        longLine = false;
      }
      if (tail.length > 16385) { longLine = true; tail = tail.slice(-1); }
    }
    if (!longLine) remaining.delete(webAddress(tail));
  } finally { reader.releaseLock(); }
  if (!remaining.size) return 0;
  const suffix = (tail ? '\r\n' : '') + [...remaining].join('\r\n') + '\r\n';
  const writer = await fileHandle.createWritable({keepExistingData:true});
  try {
    const current = await fileHandle.getFile();
    if (file.size !== current.size || file.lastModified !== current.lastModified) throw new Error('메모 파일이 변경됐습니다.');
    await writer.seek(file.size);
    await writer.write(suffix);
    await writer.close();
  } catch (error) {
    await writer.abort().catch(()=>{});
    throw error;
  }
  return remaining.size;
}

export function installClosedTabNote() {
  let enabled = false, timer, savedAt = 0, problem = '', initialized = false;
  let pending = new Set();
  const save = () => storeLocalConfig(stateKey, {enabled, savedAt, pending:[...pending]});
  const status = () => ({enabled, savedAt, waiting:pending.size, problem});
  const notify = () => chrome.runtime.sendMessage({event:'closed-note', status:status()}).catch(()=>{});
  let queue = Promise.resolve();
  function run(task) {
    const next = queue.then(task);
    queue = next.catch(() => { problem = '기록을 저장하지 못했습니다. 저장 공간과 권한을 확인하세요.'; notify(); });
    return next;
  }
  function schedule() {
    if (!timer) timer = setTimeout(() => { timer = null; void run(flush); }, 450);
  }
  async function flush() {
    if (!enabled || !pending.size) return;
    try {
      const directory = await localConfig(folderKey);
      await validateNoteFolder(directory);
      await appendClosedUrls(directory, [...pending]);
      savedAt = Date.now();
      pending.clear();
      problem = '';
      await save();
      await chrome.alarms.clear(retryAlarm);
    } catch {
      problem = '파일 쓰기 대기 중입니다. 폴더 권한과 파일의 UTF-8 인코딩을 확인하세요.';
      await chrome.alarms.create(retryAlarm, {delayInMinutes:5});
    }
    notify();
  }
  async function seed() {
    const entries = {};
    for (const tab of await chrome.tabs.query({windowType:'normal'})) {
      const url = !tab.incognito && webAddress(tabAddress(tab));
      if (url) entries[prefix + tab.id] = url;
    }
    await chrome.storage.session.set(entries);
  }
  async function forgetTabs() {
    const all = await chrome.storage.session.get(null);
    await chrome.storage.session.remove(Object.keys(all).filter(key=>key.startsWith(prefix)));
  }
  let closing;
  function remember(tab) {
    if (tab.incognito || (initialized && !enabled)) return;
    closing = null;
    const key = prefix + tab.id;
    const url = webAddress(tabAddress(tab));
    void run(() => enabled && (url ? chrome.storage.session.set({[key]:url}) : chrome.storage.session.remove(key)));
  }
  chrome.tabs.onCreated.addListener(remember);
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    if (change.url !== undefined || change.status === 'complete') remember(tab);
  });
  chrome.tabs.onReplaced.addListener((added, removed) => {
    closing = null;
    void run(async () => {
      if (!enabled) return;
      await chrome.storage.session.remove(prefix + removed);
      const tab = await chrome.tabs.get(added).catch(()=>null);
      const url = tab && !tab.incognito && webAddress(tabAddress(tab));
      if (url) await chrome.storage.session.set({[prefix + added]:url});
    });
  });
  chrome.tabs.onRemoved.addListener(id => {
    if (initialized && !enabled) return;
    const key = prefix + id;
    if (closing) { closing.push(key); return; }
    const keys = closing = [key];
    void run(async () => {
      if (closing === keys) closing = null;
      if (!enabled) return;
      const values = await chrome.storage.session.get(keys);
      for (const key of keys) if (values[key]) pending.add(values[key]);
      if (!pending.size) return;
      await save();
      await chrome.storage.session.remove(keys);
      schedule();
    });
  });
  chrome.alarms.onAlarm.addListener(alarm => { if (alarm.name === retryAlarm) void run(flush); });
  void run(async () => {
    const state = await localConfig(stateKey);
    enabled = state?.enabled === true;
    initialized = true;
    pending = new Set(state?.pending || []);
    savedAt = state?.savedAt || 0;
    if (enabled) {
      if (pending.size) schedule();
      await seed();
    }
  });
  return (command, recent = []) => run(async () => {
    if (command === 'enable') {
      const directory = await localConfig(folderKey);
      await validateNoteFolder(directory);
      await directory.getFileHandle(noteName, {create:true});
      await seed();
      enabled = true;
      problem = '';
      for (const url of recent.map(webAddress).filter(Boolean)) pending.add(url);
      await save();
      await flush();
    } else if (command === 'pause' || command === 'clear') {
      if (command === 'pause') await flush();
      enabled = false;
      clearTimeout(timer); timer = null;
      if (command === 'clear') { pending.clear(); savedAt = 0; problem = ''; }
      await save();
      await forgetTabs();
      await chrome.alarms.clear(retryAlarm);
    } else if (command === 'retry') await flush();
    if (command !== 'status') notify();
    return status();
  });
}
