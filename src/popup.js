import { tabAddress, urlInfo } from './core.js';
import { $, rpc, toast, download, fileName, folderOptions, dateText, initializeDialogs } from './ui.js';
import { mountTabOverview } from './popup-tabs.js';

const privateContext = Boolean(chrome.extension.inIncognitoContext);
let currentUrl = '', draftChain = Promise.resolve(), checkpointId = null, initialized = false, opening = false;
const source = chrome.tabs.query({ active: true, currentWindow: true })
  .then(async ([tab]) => ({ tab, baseWindowId: tab?.windowId ?? (await chrome.windows.getCurrent()).id }));
let draftVersion=0,savingQuick=false;
const fields = ['title', 'url', 'note', 'tags', 'folder'];
const editedFields = new Set();
const restoreDraft = $('#restore-draft');
const duplicateDialog = $('#duplicate-dialog');
const draft = () => ({ ...Object.fromEntries(fields.map(key => [key, $(`#${key}`).value])), favorite:$('#favorite').checked });
function saveDraft() {
  if (!initialized || privateContext) return;
  draftVersion++;
  const value = { ...draft(), currentUrl, at: Date.now() };
  // A single bounded draft; serialized writes also prevent stale writes after Save.
  draftChain = draftChain.catch(() => {}).then(() => chrome.storage.local.set({ quickDraft: value }));
  draftChain.catch(() => { $('#draft-hint').textContent = '초안 임시 저장 실패 · 입력 내용을 복사해두세요.'; });
}
function loadDraft(saved) {
  for (const key of fields) if (typeof saved[key] === 'string' && !editedFields.has(key)) $(`#${key}`).value = saved[key];
  if (!editedFields.has('favorite')) $('#favorite').checked = !!saved.favorite;
  $('#draft-hint').textContent = '작성하던 초안을 복구했습니다.';
  restoreDraft.hidden = true;
}
function confirmDuplicate(title) {
  $('#duplicate-message').textContent = `이미 저장한 URL입니다. ${title}`;
  duplicateDialog.returnValue = '';
  duplicateDialog.showModal();
  return new Promise(resolve => {
    duplicateDialog.addEventListener('close', () => resolve(duplicateDialog.returnValue === 'save'), { once: true });
  });
}
async function openView(view, button) {
  if (opening) return;
  opening = true;
  const caption = button.querySelector('span');
  const label = caption?.textContent;
  button.disabled = true;
  if (caption) caption.textContent = '여는 중…';
  try {
    const { tab, baseWindowId } = await source;
    await rpc('openManager', { view, baseWindowId, tabId: view === 'offline' ? tab?.id : undefined });
    window.close();
  } catch (error) { toast(error.message, true); }
  finally { if (caption) caption.textContent = label; button.disabled = false; opening = false; }
}
async function saveCheckpoint() {
  const button = $('#checkpoint'); button.disabled = true; button.setAttribute('aria-busy', 'true'); button.querySelector("span").textContent = '저장·검증 중…';
  try {
    const { baseWindowId } = await source;
    const result = await rpc('checkpoint', { baseWindowId }); checkpointId = result.record.id;
    $('#checkpoint-result').textContent = `${result.record.windows}개 창 · ${result.record.tabs.length}개 탭 저장 완료 · ${dateText(result.record.createdAt)}${result.excluded.length ? ` · 제외 ${result.excluded.length}개` : ''}`;
    $('#checkpoint-export').hidden = false;
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); button.querySelector("span").textContent = '복구본 저장'; }
}
for (const [id, view] of Object.entries({ 'opening-settings': 'opening', bulk: 'bulk', offline: 'offline', archive: 'archive' })) {
  const button = $('#' + id);
  button.addEventListener('click', event => openView(view, event.currentTarget));
  button.disabled = false;
}
$('#save-window-group').addEventListener('click', async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.querySelector("span").textContent = '저장 중…';
  try {
    const { baseWindowId } = await source;
    const {count} = await rpc('saveCurrentGroup', {baseWindowId});
    toast(`현재 창의 ${count}개 탭을 묶음으로 저장했습니다.`);
  } catch (error) { toast(error.message, true); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); button.querySelector("span").textContent = '현재 탭 전체 저장'; }
});
$('#checkpoint').addEventListener('click', saveCheckpoint);
$('#checkpoint-export').addEventListener('click', async () => {
  if (!checkpointId) return;
  try { download(await rpc('export', { recoveryId: checkpointId }), fileName('url-drawer-recovery')); toast('파일 저장을 요청했습니다. 다운로드 상태를 확인하세요.'); }
  catch (error) { toast(error.message, true); }
});
function rememberEdit(event) {
  if (!initialized) editedFields.add(event.target.id);
  else saveDraft();
}
$('#quick-form').addEventListener('input', rememberEdit);
$('#quick-form').addEventListener('change', rememberEdit);
$('#quick-form').addEventListener('submit', async event => {
  event.preventDefault();if(!initialized||savingQuick)return;savingQuick=true;const version=draftVersion; const button = $('#save'); button.disabled = true;
  try {
    const data = draft(); let result = await rpc('save', { record: { type: 'link', ...data, folderId: data.folder, source: '현재 탭' } });
    if (result.duplicate) {
      if (await confirmDuplicate(result.duplicate.title)) result = await rpc('save', { record: { type: 'link', ...data, folderId: data.folder, source: '현재 탭' }, forceDuplicate: true });
      else { toast('기존 링크는 변경하지 않았습니다. 전체 관리에서 편집할 수 있어요.'); return; }
    }
    // Queue the removal with writes, and retain any edits made while saving.
    if (!privateContext) {
      draftChain=draftChain.catch(()=>{}).then(()=>version===draftVersion?chrome.storage.local.remove('quickDraft'):undefined);
      await draftChain;
    }
    $('#draft-hint').textContent=privateContext ? '일반 창의 URL 서랍에 저장했습니다.' :
      version===draftVersion?`${data.favorite ? '즐겨찾기에' : '일반 링크에'} 저장 완료 · 브라우저를 닫아도 유지됩니다.`:'이전 내용은 저장했습니다. 이후 입력은 초안으로 보관 중입니다. 다시 저장해주세요.';
    toast(data.favorite ? '즐겨찾기에 저장했습니다.' : '일반 링크에 저장했습니다.');
  } catch (error) { toast(error.message, true); } finally { savingQuick=false;button.disabled = false; }
});
initializeDialogs();
async function initialize() {
  if (privateContext) {
    for (const id of ['manage','opening-settings','save-window-group','checkpoint','bulk','popup-link-kind']) $('#' + id).hidden = true;
    $('.popup-header .brand > span:last-child').textContent = 'URL 서랍 · 시크릿';
    $('#scope-all > span').textContent = '모든 시크릿 창';
    document.body.classList.add('private-popup');
  } else {
    $('#save-window-group').disabled = $('#checkpoint').disabled = false;
  }
  const [{ tab, baseWindowId }, config, stored] = await Promise.all([
    source.then(result => {
      mountTabOverview(result.baseWindowId);
      // Toolbar actions need the source window, not the folder tree or draft.
      document.dispatchEvent(new Event('drawer-popup-ready'));
      return result;
    }),
    rpc('init'), privateContext ? null : chrome.storage.local.get('quickDraft'),
  ]);
  $('#folder').innerHTML = folderOptions(config.folders);
  $('#draft-hint').textContent = '';
  try {
    currentUrl = urlInfo(tabAddress(tab)).url;
    if (!editedFields.has('url')) $('#url').value = currentUrl;
    if (!editedFields.has('title')) $('#title').value = (tab.title || new URL(currentUrl).host).slice(0, 200);
  }
  catch { $('#url').placeholder = 'https://example.com'; $('#draft-hint').textContent = '이 화면은 바로 저장할 수 없어요. 웹 주소를 입력하세요.'; }
  $('#current-page-label').title = $('#current-page-label').textContent = tab?.title || '현재 탭';
  const saved = stored?.quickDraft;
  if (saved && saved.currentUrl === currentUrl) loadDraft(saved);
  else if (saved) {
    restoreDraft.hidden = false;
    restoreDraft.onclick = () => {
      loadDraft(saved);
      restoreDraft.onclick = null;
      $('#note').focus();
    };
  }
  if (privateContext && currentUrl) $('#draft-hint').textContent = '저장을 누르면 일반 창의 URL 서랍에 추가돼요.';
  initialized = true;
  if (editedFields.size) saveDraft();
  $('#save').disabled = false;
}
initialize().catch(error => {
  document.dispatchEvent(new Event('drawer-popup-ready'));
  toast(error.message, true);
});
