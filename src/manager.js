import {recoveryCard, installRecoveryPreview} from './recovery-preview.js';
import { parseUrls, copyText, LIMITS, matchRecord, groupOrder, moveTabOrder, tabDropOrder, groupTabIndices, appendGroupTabs, folderScope, isBrowserBookmark, openingSettings, OPEN_TARGETS, TAB_LOAD_TIMEOUT_MS } from './core.js';
import { $, esc, rpc, toast, copyToClipboard, download, fileName, folderOptions, dateText, sizeText, initializeDialogs, createMouseMenu, bookmarkDateText, pagination, editTitleDialog, openTargetOptions, SEASON_THEME_STORAGE_KEY } from './ui.js';
import { bookmarkFolderName, bookmarkFolderPath, rollupBookmarkFolders } from './bookmark-folder-model.js';
import { renderArchive, archiveBusy, disposeArchive } from './archive-ui.js';
import {mountBackupTools,saveAllTabsFolder,fullDiskBackup} from './backup-ui.js';
import {confirmDeletion, confirmRemoval} from './confirm-delete.js';
import {urlLink,installUrlLinks} from './url-links.js';
import {groupTools,groupToolsSummary,groupEditor,groupWorkspace,groupTabList,updateGroupSelection,chooseGroupAddition} from './group-ui.js';
import {installGroupDrag} from './group-drag.js';
import {DUPLICATE_MODES, duplicatePlan, filterNewTabs, mergeGroupTabs, moveSelection, selectIndices} from './group-edit.js';
import {mountContextMenuSettings} from './context-menu-ui.js';
import {mountArchiveLibrary} from './archive-library-ui.js';
import {readBookmarkFile} from './bookmark-file.js';
import { mountMarkdownNotes } from './markdown-notes-ui.js';
import { mountClosedNote } from './closed-tab-note-ui.js';
import { folderMergeTargets } from './folder-merge.js';
import { syncWork } from './library-sync.js';
import { ancestorIds, folderWindow, visibleFolderRows } from './folder-window.js';

const privateContext = Boolean(chrome.extension.inIncognitoContext);
let managerTabId;
document.body.classList.toggle('private-drawer',privateContext);
if (privateContext) {
  const brand = $('.sidebar .brand');
  brand.href = 'manager.html?view=archive';
  brand.querySelector('small').textContent = '시크릿 보관함';
}
const params = new URLSearchParams(location.search);
const state = { view: params.get('view') || 'groups', baseWindowId: Number(params.get('window')) || null, page: 0, q: '', folderId: '', selection: new Set(), rows: [], editor: null, dirty: false, groupSelection: new Set(),groupCatalogSelection:new Set(), init: null, job: null, importRaw: null, bookmarkMode: 'file', bookmarks: null, sessions: [], tabResult: null, dismissedJob: null };
installUrlLinks(document, async (_link, url) => {
  const {openTarget} = openingSettings(state.init?.settings);
  if (openTarget === 'reuse') await beginOpen([{url}]);
  else if (openTarget === 'new') await chrome.windows.create({ url });
  else {
    const tab = await chrome.tabs.getCurrent();
    await chrome.tabs.create({ url, windowId: tab?.windowId, active: true });
  }
}, { openKeyboard: true });
const pages = {
  offline: ['', '페이지 저장', '열린 탭을 선택해 웹페이지와 이미지, 동영상을 PC에 저장합니다.'],
  bulk: ['QUICK TOOLS', '여러 URL 열기', '주소를 한 번에 붙여넣고 열거나 탭 묶음으로 저장하세요.'],
  tabs: ['LIVE TABS', '열린 탭', '현재 창이나 모든 창에서 탭을 선택해 URL을 복사하거나 묶음으로 저장하세요.'],
  recovery: ['', '탭 복구본', '저장 시점의 탭 목록을 확인하고 필요한 탭을 다시 열 수 있습니다.'],
  inbox: ['', '일반 링크', '주소와 메모를 관리합니다. 웹페이지 내용까지 남기려면 페이지 저장을 선택하세요.'],
  favorites: ['', '즐겨찾기', '별표를 붙인 링크입니다. 별표를 해제하면 일반 링크로 돌아갑니다.'],
  'saved-bookmarks': ['', '가져온 북마크', '브라우저나 HTML 파일에서 가져온 북마크 사본입니다.'],
  archive: ['', '보관함', 'PC에 저장한 페이지와 브라우저에 따로 보관한 링크를 구분해 볼 수 있습니다.'],
  markdown: ['', '마크다운 메모', '보관 폴더에 저장된 .md 파일을 열고 편집하세요.'],
  groups: ['WORKSPACES', '탭 묶음', '함께 열 주소를 하나의 묶음으로 저장하세요. 기존 묶음에는 URL을 추가할 수 있습니다.'],
  sessions: ['', '최근 닫은 탭', '닫은 주소를 TXT 파일에 모으거나 브라우저의 최근 기록에서 탭을 다시 열 수 있습니다.'],
  trash: ['', '링크·묶음 휴지통', '삭제한 링크와 탭 묶음을 복원합니다. 삭제한 페이지 파일은 보관함의 페이지 휴지통에서 찾을 수 있습니다.'],
  settings: ['PREFERENCES', '설정 · 백업', '복구 방식과 저장 공간을 관리하세요.'],
  about: ['ABOUT', '프로그램 정보', '버전, 업데이트 내역, 단축키 안내와 후원 정보를 확인합니다.'],
  opening: ['TAB OPENING', '탭 열기 설정', '탭을 열 위치와 여는 속도를 정하세요.'],
  bookmarks: ['BRING YOUR LINKS', '브라우저 북마크 가져오기', '다른 브라우저의 즐겨찾기를 URL 서랍에 모아보세요.']
};
let parseTimer, searchTimer, saveTimer, jobTimer, syncTimer, renderToken = 0, busyCheckpoint = false, editSequence = 0, saving = Promise.resolve();
let catalogPaintKey = '', folderRows = [], folderPaintQueued = false;
const folderExpanded = new Set();
const pendingTopics = new Set();
let viewEpoch=0,editorEpoch=0,recordRequest=0,jobRequest=0;
let managerReady, sidebarFolderSignature, markdownNotes;
const selectedFolders = new Set();
let folderSelectionAnchor;
const content = $('#content');
const mouseMenu = createMouseMenu();
const savingSettings = new Set();
state.catalogSelection = new Set();
const isCatalog = () => ['inbox', 'favorites', 'saved-bookmarks', 'archive', 'groups', 'trash'].includes(state.view);
const bookmarkImportRunning = () => state.bookmarkImport?.phase === 'running';
async function refreshInit() {
  state.init = await rpc('init');
  updateInitUi();
}
function updateInitUi() {
  const defaultTarget = openingSettings(state.init.settings).openTarget;
  for (const option of content.querySelectorAll('select:is(#open-target, #group-open-target) option[value=""]')) {
    option.textContent = `기본 설정 · ${OPEN_TARGETS[defaultTarget]}`;
  }
  $('#storage-label').textContent = `${sizeText(state.init.used)} / ${sizeText(state.init.limit)}`;
  $('#storage-progress').value = state.init.used / state.init.limit;
  renderSidebarFolders();
  const notices = [];
  if (state.init.offeredId && state.view !== 'recovery') notices.push('<span>이전 작업의 저장본이 있습니다. 닫았던 탭을 다시 열어보세요.</span><button data-action="go-recovery">복구 보기 ↗</button>');
  else if (state.init.used >= state.init.limit * .8) notices.push('<span>저장 공간을 80% 이상 사용하고 있습니다. 백업 후 필요 없는 항목을 정리하세요.</span><button data-action="go-settings">백업 · 정리</button>');
  else if (state.init.backupStatus?.ok === false) {
    const last = state.init.backupStatus;
    const reason = /권한|폴더를 먼저 연결/.test(last.message || '') ? '다시 시도하면 필요한 경우 폴더 접근을 요청합니다.' : last.message;
    notices.push(`<span>최근 자동 백업 실패${last.at ? ' · '+esc(dateText(last.at)) : ''}. ${esc(reason || '저장 상태를 확인하세요.')}</span><button data-action="retry-backup">백업 다시 시도</button>`);
  }
  else if (state.init.backgroundError) notices.push('<span>최근 자동 저장을 완료하지 못했습니다. 모든 창 복구본 저장으로 다시 확인하세요.</span><button data-action="checkpoint">지금 저장</button>');
  if (state.init.protectUndo) notices.push(`<span>되돌릴 수 있는 최근 작업이 있습니다. ${state.init.protectUndo.count}개 항목.</span><button data-action="undo-protect">마지막 대량 작업 되돌리기</button>`);
  $('#offer').hidden = !notices.length; $('#offer').className = 'notice'; $('#offer').innerHTML = notices.join('');
  if (state.view === 'settings') {
    $('#backup-interval')?.dispatchEvent(new CustomEvent('backup-status',{detail:{
      failed:state.init.backupStatus?.ok===false,interval:state.init.settings.backupInterval
    }}));
    for (const input of content.querySelectorAll('[data-setting]')) {
      if (!savingSettings.has(input.dataset.setting)) input.checked = state.init.settings[input.dataset.setting];
    }
  }
}
function scheduleFolderPaint() {
  if (folderPaintQueued) return;
  folderPaintQueued = true;
  requestAnimationFrame(() => { folderPaintQueued = false; paintFolderWindow(); });
}
function paintFolderWindow() {
  const container = $('#folders');
  const scroller = container.querySelector('.folder-window');
  if (!scroller) return;
  const view = folderWindow(folderRows, container.scrollTop, container.clientHeight || 320);
  scroller.style.height = `${view.height}px`;
  const paintKey = `${view.start}:${view.end}:${view.offset}:${state.folderId}:${view.items.map(row => `${row.id}:${row.open}:${row.depth}`).join('|')}`;
  if (scroller.dataset.paint === paintKey) return;
  scroller.dataset.paint = paintKey;
  const pane = document.createElement('div');
  pane.className = 'folder-pane';
  pane.style.transform = `translateY(${view.offset}px)`;
  for (const row of view.items) {
    const item = document.createElement('div');
    item.className = 'folder-item';
    item.style.paddingLeft = `${row.depth * 12}px`;
    const toggle = row.branch
      ? `<button type="button" class="folder-toggle" data-action="folder-toggle" data-id="${esc(row.id)}" aria-expanded="${row.open}" aria-label="${esc(row.title)} 하위 폴더 ${row.open ? '접기' : '펼치기'}">›</button>`
      : '<span class="folder-toggle" aria-hidden="true"></span>';
    item.innerHTML = `${toggle}<button class="nav-item ${state.folderId === row.id ? 'active' : ''}" data-action="folder-view" data-id="${esc(row.id)}" title="${esc(row.title)}" aria-pressed="${selectedFolders.has(row.id)}">▱ ${esc(row.title)}</button><button class="icon-button" data-action="folder-remove" data-id="${esc(row.id)}" aria-label="${esc(row.title)} 폴더 삭제">×</button>`;
    pane.append(item);
  }
  scroller.replaceChildren(pane);
  const count = $('#folder-selection-count');
  if (count) count.textContent = `${selectedFolders.size}개 선택`;
  const merge = $('[data-action=merge-folders]');
  if (merge) merge.disabled = selectedFolders.size < 2;
  $('#folder-selection').hidden = selectedFolders.size === 0;
}
function renderSidebarFolders() {
  const container = $('#folders'), folders = state.init.folders;
  const signature = `${folders.length}:${state.folderId}:${folders.map(folder => `${folder.id}:${folder.parentId}:${folder.title}`).join('\n')}`;
  if (!container.dataset.virtual) {
    container.dataset.virtual = '1';
    container.addEventListener('scroll', scheduleFolderPaint, { passive: true });
    container.replaceChildren(document.createElement('div'));
    container.firstElementChild.className = 'folder-window';
  }
  if (signature === sidebarFolderSignature && container.dataset.activeFolder === state.folderId) return;
  sidebarFolderSignature = signature;
  if (container.dataset.activeFolder !== state.folderId) {
    for (const id of ancestorIds(folders, state.folderId)) folderExpanded.add(id);
    container.dataset.activeFolder = state.folderId;
  }
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  for (const id of selectedFolders) if (!byId.has(id)) selectedFolders.delete(id);
  if (!byId.has(folderSelectionAnchor)) folderSelectionAnchor = null;
  folderRows = visibleFolderRows(folders, folderExpanded);
  paintFolderWindow();
}
function drawFolderSelection() {
  for (const button of document.querySelectorAll('#folders [data-action=folder-view]')) {
    button.setAttribute('aria-pressed', String(selectedFolders.has(button.dataset.id)));
  }
  $('#folder-selection').hidden = selectedFolders.size === 0;
  $('#folder-selection-count').textContent = `${selectedFolders.size}개 선택`;
  $('[data-action=merge-folders]').disabled = selectedFolders.size < 2;
}
function selectFolder(event, button) {
  const id = button.dataset.id;
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey) {
    const visible = folderRows.map(row => row.id);
    const end = visible.indexOf(id), anchor = visible.indexOf(folderSelectionAnchor);
    if (!additive) selectedFolders.clear();
    if (end >= 0) {
      const start = anchor < 0 ? end : anchor;
      for (const item of visible.slice(Math.min(start, end), Math.max(start, end) + 1)) selectedFolders.add(item);
    }
    if (anchor < 0) folderSelectionAnchor = id;
  } else {
    if (!additive) selectedFolders.clear();
    if (additive && selectedFolders.has(id)) selectedFolders.delete(id);
    else selectedFolders.add(id);
    folderSelectionAnchor = id;
  }
  drawFolderSelection();
}
async function navigate(view, folderId = '',{skipEditor=false, archiveFolder=false, tabId, analyze=false, autoStore=false}={}) {
  if (privateContext && !['archive','offline'].includes(view)) { view = 'archive'; folderId = ''; }
  if (state.view === 'markdown' && view === 'markdown' && markdownNotes) return true;
  if (markdownNotes && !markdownNotes.canLeave()) return false;
  const request=++viewEpoch,selection=++recordRequest;++renderToken;
  catalogPaintKey = '';
  await managerReady;
  if (request !== viewEpoch || selection !== recordRequest) return false;
  clearTimeout(parseTimer);clearTimeout(searchTimer);
  mouseMenu.hide();
  if (!pages[view]) view = 'bulk';
  if (state.view === 'offline' && archiveBusy()) {
    if (!confirm('진행 중인 페이지 파일 저장을 취소하고 이동할까요?')) return;
    disposeArchive();
    // Wait for the pending write to abort before permitting another file operation.
    while (archiveBusy()) await new Promise(resolve => setTimeout(resolve, 50));
  }
  if((!skipEditor&&!await leaveEditor()) || request!==viewEpoch || selection!==recordRequest)return false;
  if (state.view === 'offline' && view !== 'offline') disposeArchive();
  if (state.view !== view) content.innerHTML = '<p class="panel drawer-loading" role="status">불러오는 중…</p>';
  markdownNotes = null;
  clearTimeout(saveTimer);editorEpoch++; state.importRaw = null; state.editor = null; state.dirty = false;
  state.view = view; state.folderId = folderId; state.page = 0; state.q = ''; state.bookmarkFolderQuery = ''; state.selection.clear(); state.catalogSelection.clear();
  document.body.dataset.currentView=view;clearCatalogGroups();
  const query = new URLSearchParams({ view }); if (state.baseWindowId) query.set('window', state.baseWindowId);
  if (folderId) query.set('folder', folderId);
  if (archiveFolder) query.set('panel', 'folder');
  if (view === 'offline' && Number.isInteger(tabId)) query.set('tab', tabId);
  history.replaceState(null, '', `?${query}`);
  document.querySelectorAll('.sidebar button[data-view]').forEach(button => {
    const current = button.dataset.view === view && !folderId;
    button.classList.toggle('active', current);
    if (current) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  const [kicker, title, description] = pages[view];
  $('#page-kicker').hidden = !kicker; $('#page-kicker').textContent = kicker;
  $('#page-title').textContent = folderId ? state.init.folders.find(f => f.id === folderId)?.title || title : title;
  $('#page-description').textContent = description; $('#add-link').hidden = !isCatalog() || ['archive', 'trash', 'saved-bookmarks'].includes(view);
  $('#add-link').textContent = view==='groups'?'+ 새 탭 묶음':view === 'favorites' ? '+ 즐겨찾기 추가' : '+ URL 추가';
  $('.new-url-group').hidden = view !== 'groups';
  const archiveSwitch = $('#archive-switch');
  archiveSwitch.hidden = !['archive','offline'].includes(view);
  archiveSwitch.textContent = view === 'archive' ? '＋ 페이지 저장' : '보관함 열기';
  archiveSwitch.onclick = () => navigate(view === 'archive' ? 'offline' : 'archive').catch(error => toast(error.message, true));
  if (privateContext && view === 'archive') $('#page-description').textContent = '시크릿 창에서 저장한 페이지와 연결 폴더를 관리합니다.';
  updateInitUi();
  await renderView({ tabId, analyze, autoStore });
  if (request !== viewEpoch) return false;
  if (archiveFolder && request === viewEpoch) showArchiveFolder();
  return true;
}
async function renderView({ tabId, analyze, autoStore } = {}) {
  const epoch=viewEpoch;
  content.setAttribute('aria-busy', 'true');
  try {
    if (isCatalog()) await renderCatalog();
    else if (state.view === 'bulk') renderBulk();
    else if (state.view === 'tabs') await renderTabs();
    else if (state.view === 'recovery') await renderRecovery();
    else if (state.view === 'sessions') await renderSessions();
    else if (state.view === 'settings') await renderSettings();
    else if (state.view === 'about') renderAbout();
    else if (state.view === 'opening') renderOpeningSettings();
    else if (state.view === 'bookmarks') await renderBookmarks();
    else if (state.view === 'offline') await renderArchive(state.baseWindowId, tabId, analyze, autoStore);
    else if (state.view === 'markdown') {
      markdownNotes = mountMarkdownNotes(content);
      await markdownNotes.ready;
    }
  } finally { if(epoch===viewEpoch)content.setAttribute('aria-busy', 'false'); }
}
function renderBulk() {
  content.innerHTML = `<div class="bulk-layout"><section class="panel"><div class="panel-head"><h2>주소 붙여넣기</h2><span class="pill">최대 1,000개</span></div><label class="sr-label" for="url-input">열고 싶은 URL 목록</label><textarea id="url-input" class="url-input" spellcheck="false" placeholder="https://example.com/course&#10;https://example.com/reference&#10;https://example.com/project&#10;&#10;URL을 여러 개 복사해서 여기에 붙여넣으세요."></textarea><div class="input-caption"><span>줄바꿈 · 공백 구분을 지원해요.</span><span id="parse-count" aria-live="polite">입력한 주소가 여기에 표시됩니다.</span></div><div class="options"><label class="check"><input type="checkbox" id="dedupe" checked>입력 내 중복 제거</label><label class="check"><input type="checkbox" id="skip-existing">이미 열린 URL 건너뛰기</label></div><div id="parse-issues"></div><div class="actions-row"><div class="toolbar"><select id="open-target" aria-label="탭을 열 대상">${openTargetOptions("", openingSettings(state.init.settings).openTarget)}</select><button data-action="bulk-clear" class="text-button">비우기</button></div><div class="toolbar"><button data-action="bulk-save" id="bulk-save" disabled>탭 묶음으로 저장</button><button data-action="bulk-open" id="bulk-open" class="primary" disabled>모두 열기 ↗</button></div></div></section><aside class="bulk-aside"><div class="side-note"><h3>한 번에 붙여넣고, 한 번에 열기</h3><div class="step"><span class="step-number">1</span><div><strong>주소를 모아 붙여넣으세요.</strong><p>메모장이나 채팅에 적어둔 여러 줄을 그대로 가져오세요.</p></div></div><div class="step"><span class="step-number">2</span><div><strong>목록을 확인하고 모두 열기.</strong><p>필요한 주소만 순서대로 열어요. 중복이나 잘못된 주소는 따로 알려드려요.</p></div></div><div class="step"><span class="step-number">3</span><div><strong>무거워지지 않도록 조금씩.</strong><p>설정한 간격으로 한 개씩 열며, 언제든 멈출 수 있어요.</p></div></div></div><div class="soft-panel"><h3>다시 복사해두고 싶다면</h3><p>열려 있는 모든 탭의 주소를 한 줄씩 복사해 메모장에 보관하세요.</p><button data-action="copy-window">현재 창 URL 모두 복사</button><button data-action="copy-all-windows" class="text-button">모든 일반 창 URL 복사</button></div></aside></div>`;
}
function parseBulk() {
  if(!$('#url-input'))return null;
  try {
    const result = parseUrls($('#url-input').value, $('#dedupe').checked);
    $('#parse-count').textContent = `유효 ${result.valid.length}개 · 중복 ${result.duplicates}개 · 제외 ${result.invalid.length}개`;
    $('#bulk-open').disabled = !result.valid.length; $('#bulk-save').disabled = !result.valid.length;
    $('#bulk-open').textContent = result.valid.length ? `모두 열기 (${result.valid.length}개) ↗` : '모두 열기 ↗';
    const ambiguous = result.valid.filter(r => r.ambiguous);
    $('#parse-issues').innerHTML = `${ambiguous.length ? '<p class="small muted">주소 끝의 문장 부호를 확인해주세요. URL에 포함될 수 있어 자동으로 제거하지 않았습니다.</p>' : ''}${result.invalid.length ? `<details><summary>제외한 항목 ${result.invalid.length}개 확인</summary><ul>${result.invalid.slice(0, 50).map(r => `<li>${esc(r.input)} — ${esc(r.reason)}</li>`).join('')}</ul></details>` : ''}`;
    return result;
  } catch (error) { $('#parse-count').textContent = error.message; $('#bulk-open').disabled = true; $('#bulk-save').disabled = true; return null; }
}
async function chooseReuseTab(count) {
  const managerTab = await chrome.tabs.getCurrent();
  const {rows, baseWindowId} = await rpc('tabs', {baseWindowId:managerTab?.windowId});
  if (!rows.length) {
    toast('기존 웹 탭이 없어 현재 창에 새 탭으로 엽니다.');
    return {target:'current',baseWindowId};
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'reuse-tab-dialog';
  dialog.className = 'folder-dialog';
  dialog.setAttribute('aria-labelledby','reuse-tab-heading');
  dialog.innerHTML = `<form method="dialog">
    <h2 id="reuse-tab-heading">사용할 기존 웹 탭 선택</h2>
    <p>${count > 1 ? '선택한 탭에 첫 URL을 열고, 나머지는 같은 창의 새 탭에 엽니다.' : '선택한 탭에서 URL을 엽니다.'}</p>
    <label>기존 웹 탭<select name="tab" required autofocus><option value="">탭을 선택하세요</option>
      ${rows.map(row => `<option value="${row.id}">${esc(row.title)} · ${esc(row.url.slice(0,180))}</option>`).join('')}
    </select></label>
    <div class="toolbar"><button type="button">취소</button><button type="submit" value="open" class="primary">선택한 탭에서 열기</button></div></form>`;
  const form = dialog.querySelector('form');
  form.querySelector('[type=button]').onclick = () => dialog.close();
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'open'), {once:true}));
  dialog.showModal();
  const accepted = await closed;
  const row = accepted && rows.find(tab => String(tab.id) === form.elements.tab.value);
  dialog.remove();
  return row ? {target:'reuse',baseWindowId,reuseTab:{id:row.id,url:row.url}} : null;
}
async function beginOpen(tabs, options = {}) {
  if (state.startingJob || state.choosingOpenTarget) return;
  if (!tabs.length) throw new Error('열 주소를 하나 이상 선택하세요.');
  const target = options.target || openingSettings(state.init.settings).openTarget;
  if (tabs.length > 20 && !confirm(`URL ${tabs.length}개를 열까요? '${OPEN_TARGETS[target]}' 방식으로 진행하며 언제든 중지할 수 있습니다.`)) return;
  let placement = {target};
  if (target === 'reuse') {
    state.choosingOpenTarget = true;
    try { placement = await chooseReuseTab(tabs.length); }
    finally { state.choosingOpenTarget = false; }
    if (!placement) return;
  }
  state.startingJob = tabs.length;
  ++jobRequest;
  clearTimeout(jobTimer);
  renderJob();
  let startError;
  try {
    state.job = await rpc('startJob', { tabs, ...options, ...placement, confirmed: true });
  } catch (error) {
    startError = error;
  } finally {
    state.startingJob = null;
    renderJob();
  }
  if (startError) {
    // Another drawer may already own an active job. Refresh its state on rejection.
    await refreshJob().catch(() => {});
    throw startError;
  }
  await refreshJob();
}
async function copyTabs(all = false) {
  const result = await rpc('tabs', { baseWindowId: state.baseWindowId, all });
  const text = copyText(result.rows, false);
  await copyToClipboard(text, `${result.rows.length}개 URL 복사 완료${result.excluded.length ? ` · 제외 ${result.excluded.length}개` : ''}`);
}
async function checkpoint() {
  if (busyCheckpoint) return;
  busyCheckpoint = true; $('#checkpoint').disabled = true;
  const previous = $('#checkpoint').textContent; $('#checkpoint').textContent = '전체 탭 저장·검증 중…';
  try {
    const result = await rpc('checkpoint', { baseWindowId: state.baseWindowId });
    toast(`${result.record.windows}개 창 · ${result.record.tabs.length}개 탭 저장 검증 완료${result.excluded.length ? ` · 제외 ${result.excluded.length}개` : ''}`);
    if (state.view === 'recovery') await renderRecovery();
    await refreshInit();
  } finally { busyCheckpoint = false; $('#checkpoint').disabled = false; $('#checkpoint').textContent = previous; }
}
function bookmarkFolderPanel({total, folders, folderCounts, recentImport, latestBookmark}, byId) {
  const { counts, visible } = rollupBookmarkFolders(folders, folderCounts, state.folderId, byId);
  const current = byId.get(state.folderId), path = bookmarkFolderPath(byId, state.folderId);
  const button = (id, text) => `<button type="button" data-action="bookmark-folder-view" data-id="${esc(id)}">${esc(text)}</button>`;
  const available = folders.filter(folder => visible.has(folder.id));
  const children = available.filter(folder => (folder.parentId || '') === state.folderId)
    .sort((a,b) => bookmarkFolderName(a).localeCompare(bookmarkFolderName(b), 'ko', {numeric:true}));
  const tracked = byId.get(recentImport?.folderId);
  const latestPath = bookmarkFolderPath(byId, latestBookmark?.folderId);
  // Earlier versions did not record the destination. Roll up imported subfolders to their enclosing folder.
  const inferred = [...latestPath].reverse().find(folder => !folder.bookmarkImported) || latestPath[0];
  const recent = counts.get(tracked?.id) ? tracked : inferred;
  const recentDate = recent === tracked ? recentImport?.at : latestBookmark?.at;
  const root = `전체 북마크 ${total.toLocaleString()}개`;
  const panel = document.createElement('section');
  panel.className = 'panel bookmark-folder-panel';
  panel.setAttribute('aria-label', '북마크 폴더');
  panel.innerHTML = `<div class="bookmark-folder-heading">
      <nav aria-label="현재 북마크 폴더"><ol class="bookmark-folder-path">
        <li>${current ? button('', root) : `<strong aria-current="page">${root}</strong>`}</li>
        ${path.map(folder => `<li>${folder === current ? `<strong aria-current="page">${esc(bookmarkFolderName(folder))}</strong>` : button(folder.id, bookmarkFolderName(folder))}</li>`).join('')}
      </ol></nav>
      <div class="toolbar">
        <button type="button" data-action="bookmark-folder-add">+ ${current ? '하위 폴더 만들기' : '폴더 만들기'}</button>
        ${current ? `<button type="button" data-action="bookmark-folder-rename" data-id="${esc(current.id)}">이름 변경</button><button type="button" data-action="folder-remove" data-id="${esc(current.id)}">폴더 제거</button>` : ''}
      </div>
    </div>
    ${recent && recent !== current ? `<div class="bookmark-recent"><span>${recent === tracked ? '최근 가져온 위치' : '최근 저장된 위치'}</span>
      <button type="button" data-action="bookmark-folder-view" data-id="${esc(recent.id)}">${esc(bookmarkFolderPath(byId, recent.id).map(bookmarkFolderName).join(' / '))}</button>
      <small>${(counts.get(recent.id) || 0).toLocaleString()}개${recentDate ? ` · ${bookmarkDateText(recentDate)}` : ''}</small></div>` : ''}
    ${available.length ? `<div class="bookmark-folder-filter"><input id="bookmark-folder-search" type="search" aria-label="북마크 폴더 이름 검색" placeholder="폴더 이름으로 찾기" value="${esc(state.bookmarkFolderQuery || '')}">
      <span class="small muted" role="status"></span></div><ul class="bookmark-folder-list"></ul>` : ''}`;
  const search = $('#bookmark-folder-search', panel);
  if (!search) return panel;
  const list = $('.bookmark-folder-list', panel), summary = $('.bookmark-folder-filter [role=status]', panel);
  const draw = () => {
    const query = search.value.trim().toLocaleLowerCase();
    const results = query
      ? available.filter(folder => bookmarkFolderName(folder).toLocaleLowerCase().includes(query)).map(folder => ({
        folder, label: bookmarkFolderPath(byId, folder.id).map(bookmarkFolderName).join(' / ')
      })).sort((a,b) => a.label.localeCompare(b.label, 'ko', {numeric:true}))
      : children.map(folder => ({ folder, label: bookmarkFolderName(folder) }));
    summary.textContent = query ? `폴더 검색 결과 ${results.length.toLocaleString()}개` : current ? `하위 폴더 ${results.length.toLocaleString()}개` : `최상위 폴더 ${results.length.toLocaleString()}개`;
    list.hidden = !results.length;
    list.innerHTML = results.map(({folder, label}) => `<li><button type="button" data-action="bookmark-folder-view" data-id="${esc(folder.id)}" title="${esc(label)}">
      <span><span aria-hidden="true">▱ </span>${esc(label)}</span><small>${(counts.get(folder.id) || 0).toLocaleString()}개</small></button></li>`).join('');
  };
  search.addEventListener('input', () => { state.bookmarkFolderQuery = search.value; draw(); });
  draw();
  return panel;
}
async function renderCatalog() {
  mouseMenu.hide();
  const existingLibrary = state.view === 'archive' ? content.querySelector('.archive-library') : null;
  const linksOpen = !privateContext && Boolean(content.querySelector('.archive-link-notes:not([hidden])'));
  const token = ++renderToken;
  const data = await rpc('list', { view: state.view, page: state.page, q: state.q, folderId: state.folderId });
  if (token !== renderToken || data.aborted) return;
  let folderStamp = state.init?.folders?.length || 0;
  for (const folder of state.init?.folders || []) {
    folderStamp = Math.imul(folderStamp, 33) ^ (folder.updatedAt || 0) ^ (folder.bookmarkFolder ? 7 : 3);
    const title = folder.title || '';
    const parent = folder.parentId || '';
    for (let i = 0; i < title.length; i += 1) folderStamp = Math.imul(folderStamp, 33) ^ title.charCodeAt(i);
    for (let i = 0; i < parent.length; i += 1) folderStamp = Math.imul(folderStamp, 31) ^ parent.charCodeAt(i);
  }
  const paintKey = JSON.stringify([state.view, state.page, state.q, state.folderId, state.editor?.id || '', data.count, data.rows.map(row => [row.id, row.updatedAt, row.rev]), data.bookmarkSummary?.unique ?? null, folderStamp]);
  if (paintKey === catalogPaintKey && content.querySelector('.detail-grid, .group-workspace, .empty')) { state.rows = data.rows; return; }
  catalogPaintKey = paintKey;
  const lastPage=Math.max(0,Math.ceil(data.count/50)-1);if(state.page>lastPage){state.page=lastPage;return renderCatalog();}
  state.rows = data.rows;
  const visibleIds = new Set(data.rows.filter(r => r.type === 'link' && !r.deletedAt).map(r => r.id));
  state.catalogSelection = new Set([...state.catalogSelection].filter(id => visibleIds.has(id)));
  const selectionStart = $('#search')?.selectionStart;
  const focusSearch = document.activeElement?.id === 'search';
  if(state.view==='groups'){
    state.groupCount = data.count;
    const visible=new Set(data.rows.map(row=>row.id));state.groupCatalogSelection=new Set([...state.groupCatalogSelection].filter(id=>visible.has(id)));
    if (!visible.has(state.groupCatalogAnchor)) state.groupCatalogAnchor = null;
    content.innerHTML=groupWorkspace(data,state);
    if (state.folderId) content.prepend(catalogKinds());
    if (!state.folderId) {
      const folderNames = new Map(state.init.folders.map(folder => [folder.id, folder.title]));
      content.querySelectorAll('.group-inspect').forEach((button, index) => {
        const name = folderNames.get(data.rows[index].folderId);
        if (!name) return;
        const tag = document.createElement('span');
        tag.className = 'record-sub group-folder-tag';
        tag.textContent = `▱ ${name}`;
        button.append(tag);
      });
    }
    renderEditor();updateGroupCatalogSelection();
    if(focusSearch){$('#search').focus();if(selectionStart!==null)$('#search').setSelectionRange(selectionStart,selectionStart);}
    return;
  }
  const bookmarkView = state.view === 'saved-bookmarks';
  const folderLookup = bookmarkView ? new Map(data.bookmarkSummary.folders.map(folder => [folder.id, folder])) : null;
  const folderSearchFocused = bookmarkView && document.activeElement?.id === 'bookmark-folder-search';
  const folderSearchCaret = folderSearchFocused ? document.activeElement.selectionStart : null;
  const bookmarkCount = bookmarkView ? `${state.q.trim() ? '검색 결과' : state.folderId ? '이 폴더와 하위 폴더' : '저장된'} ${data.count.toLocaleString()}개 북마크 · 고유 주소 ${data.bookmarkSummary.unique.toLocaleString()}개` : '';
  const empty = bookmarkView
    ? `<div class="empty"><h2>${state.q ? '찾는 북마크가 없어요.' : state.folderId ? '이 폴더와 하위 폴더에 북마크가 없어요.' : '저장된 북마크가 없어요.'}</h2>${state.q ? '<p>다른 제목이나 주소, 원본 폴더를 검색해 보세요.</p>' : ''}</div>`
    : `<div class="empty"><h2>${state.q ? '찾는 항목이 없어요.' : state.view === 'archive' ? '보관한 링크가 없습니다.' : '아직 보관한 항목이 없어요.'}</h2><p>${state.q ? '다른 검색어나 분류를 선택해보세요.' : state.view === 'archive' ? '일반 링크에서 ‘링크만 보관함으로’를 선택하면 여기에 표시됩니다.' : 'URL을 저장하거나 열린 탭을 묶음으로 보관해보세요.'}</p>${state.view === 'archive' ? '<button data-action="catalog-kind" data-kind="inbox">일반 링크로 이동</button>' : '<button data-action="go-bulk">여러 URL 붙여넣기 ↗</button>'}</div>`;
  const rows = data.rows.map(r => {
    const location = folderLookup ? bookmarkFolderPath(folderLookup, r.folderId).map(bookmarkFolderName).join(' / ') || '미분류' : '';
    return `<div class="record-row ${state.editor?.id === r.id ? 'selected' : ''}" data-record="${esc(r.id)}" role="button" tabindex="0">
    <span class="avatar" aria-hidden="true">${r.type === 'group' ? '⊞' : esc((r.title || 'L').charAt(0).toUpperCase())}</span>
    <div class="record-text"><span class="record-title">${!bookmarkView && r.favorite ? '☆ ' : ''}${esc(r.title)}</span>
      <div class="record-sub">${r.type === 'group' ? `${r.tabCount}개 탭` : urlLink(r.url)}${r.snippet ? ` · ${esc(r.snippet)}` : ''}</div>
      ${location ? `<div class="record-sub" title="${esc(location)}">▱ ${esc(location)}</div>` : ''}
      <div class="record-sub">${esc((r.tags || []).join(' · '))}</div>
    </div>
    <span class="record-meta">${bookmarkView && r.sourceAddedAt ? `<small class="bookmark-added muted">원래 추가 · ${bookmarkDateText(r.sourceAddedAt)}</small>` : dateText(r.updatedAt)}</span>
  </div>`;
  }).join('');
  content.innerHTML = `<div class="detail-grid"><section>
    <div class="list-toolbar">
      <input type="search" id="search" aria-label="${bookmarkView ? '저장한 북마크 검색' : '제목·URL·메모·태그 검색'}" placeholder="${bookmarkView ? '제목, URL, 원본 폴더 검색' : '제목, URL, 메모, 태그 검색'}" value="${esc(state.q)}">
      <button data-action="refresh-list">새로고침</button>
      ${bookmarkView || state.view === 'inbox' ? '<button data-action="go-bookmarks">북마크 가져오기</button>' : ''}
      ${state.view === 'trash' ? '<button data-action="empty-trash" class="danger">휴지통 비우기</button>' : ''}
    </div>
    <div class="result-count">${bookmarkView ? bookmarkCount : `${data.count.toLocaleString()}개 항목`} · 최근 수정순</div>
    ${rows ? `<div class="list">${rows}</div>` : empty}
    ${pagination(state.page, data.count, 'page-prev', 'page-next')}
  </section><aside id="editor" class="editor panel"></aside></div>`;
  if (bookmarkView) content.prepend(bookmarkFolderPanel(data.bookmarkSummary, folderLookup));
  decorateCatalog();
  if(state.folderId && state.view !== 'saved-bookmarks'){
    const button=document.createElement('button');button.textContent='이 폴더의 탭 모두 복원';button.dataset.action='folder-open';
    $('.list-toolbar',content)?.append(button);
  }
  renderEditor();
  if (state.view === 'archive') {
    const links = document.createElement('section');
    links.className = 'archive-link-notes';
    links.hidden = !linksOpen;
    links.innerHTML = '<p class="small muted">브라우저에 주소와 메모만 보관합니다. 링크를 열면 원래 사이트로 이동합니다.</p>';
    links.append(content.firstElementChild);
    content.append(links);
    if (existingLibrary) content.prepend(existingLibrary);
    const files = existingLibrary || await mountArchiveLibrary(content,{
      onImported:syncLibraryView, regularFolderName:state.init.archiveFolder || '', regularReady:Boolean(state.init.archiveReady),
    });
    if (!links.isConnected || privateContext) return;
    const picker = document.createElement('div');
    picker.className = 'archive-picker';
    picker.setAttribute('role', 'group');
    picker.setAttribute('aria-label', '보관 자료 종류');
    picker.innerHTML = `<button type="button" id="archive-pages">저장한 페이지</button>
      <button type="button" id="archive-links">보관한 링크 <span>${data.count.toLocaleString()}</span></button>`;
    const [pagesButton, linksButton] = picker.children;
    const select = showLinks => {
      links.hidden = !showLinks;
      files.hidden = showLinks;
      pagesButton.setAttribute('aria-pressed', String(!showLinks));
      linksButton.setAttribute('aria-pressed', String(showLinks));
    };
    pagesButton.onclick = () => select(false);
    linksButton.onclick = () => select(true);
    select(linksOpen);
    content.prepend(picker);
  }
  if (focusSearch) { $('#search').focus(); if (selectionStart !== null) $('#search').setSelectionRange(selectionStart, selectionStart); }
  if (folderSearchFocused && $('#bookmark-folder-search')) {
    const search = $('#bookmark-folder-search');
    search.focus({preventScroll:true});
    if (folderSearchCaret !== null) search.setSelectionRange(folderSearchCaret, folderSearchCaret);
  }
}
function catalogLinks() { return state.rows.filter(r => r.type === 'link' && !r.deletedAt); }
function selectedCatalogLinks() { return catalogLinks().filter(r => state.catalogSelection.has(r.id)); }
function pageCatalogRows() { return state.view === 'trash' ? state.rows : catalogLinks(); }
function updateCatalogSelection() {
  const count = pageCatalogRows().filter(r => state.catalogSelection.has(r.id)).length;
  if ($('#catalog-selection-count')) $('#catalog-selection-count').textContent = `${count}개 선택`;
  document.querySelectorAll('[data-catalog-bulk]').forEach(b => { b.disabled = count === 0; });
  for (const row of document.querySelectorAll('[data-record]')) {
    const selected = state.catalogSelection.has(row.dataset.record); row.classList.toggle('catalog-checked', selected);
    const checkbox = row.querySelector('[data-catalog-select]'); if (checkbox) checkbox.checked = selected;
  }
}
function decorateCatalog() {
  const section = content.querySelector('.detail-grid > section'); if (!section) return;
  if (['inbox','favorites'].includes(state.view) || (state.view === 'saved-bookmarks' && state.folderId)) section.prepend(catalogKinds());
  if (state.view === 'saved-bookmarks') return;
  if (state.view === 'trash') {
    const bar = document.createElement('div'); bar.className = 'catalog-selection-toolbar';
    bar.innerHTML = '<button data-action="catalog-select-all">이 페이지 선택</button><button data-action="catalog-select-none">선택 해제</button><span id="catalog-selection-count" class="small muted">0개 선택</span><button data-action="catalog-restore" data-catalog-bulk disabled>선택 복원</button>';
    section.querySelector('.result-count').after(bar);
  }
  if (['inbox','favorites','archive'].includes(state.view)) {
    const bar = document.createElement('div'); bar.className = 'catalog-selection-toolbar';
    bar.innerHTML = '<button data-action="catalog-select-all">이 페이지 선택</button><button data-action="catalog-select-none">선택 해제</button><span id="catalog-selection-count" class="small muted">0개 선택</span><button data-action="catalog-open" data-catalog-bulk disabled>선택 열기 ↗</button><button data-action="catalog-copy" data-catalog-bulk disabled>URL 복사</button><button data-action="catalog-favorites" data-catalog-bulk disabled>★ 즐겨찾기로</button><button data-action="catalog-regular" data-catalog-bulk disabled>일반 링크로</button><button data-action="catalog-trash" data-catalog-bulk disabled>선택 항목 휴지통</button>';
    section.querySelector('.result-count').after(bar);
  }
  for (const r of pageCatalogRows()) {
    const row = [...section.querySelectorAll('[data-record]')].find(el => el.dataset.record === r.id); if (!row) continue;
    row.setAttribute('role','group'); row.setAttribute('aria-label',r.title);
    const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.dataset.catalogSelect = r.id; checkbox.className = 'catalog-checkbox'; checkbox.setAttribute('aria-label',`${r.title} 선택`); row.prepend(checkbox);
    if (state.view === 'trash') continue;
    const title = row.querySelector('.record-title'); title.textContent = r.title;
    const badge = document.createElement('span'); badge.className = `link-kind-badge ${r.favorite ? 'favorite' : ''}`; badge.textContent = r.favorite ? '즐겨찾기' : '일반 링크'; title.append(badge);
    if (r.sourceAddedAt) {
      const added = document.createElement('small');
      added.className = 'bookmark-added muted';
      added.textContent = `원래 추가 · ${bookmarkDateText(r.sourceAddedAt)}`;
      row.querySelector('.record-meta').append(added);
    }
    const star = document.createElement('button'); star.type = 'button'; star.className = `favorite-star ${r.favorite ? 'is-favorite' : ''}`; star.dataset.action = 'row-favorite'; star.dataset.id = r.id; star.textContent = r.favorite ? '★' : '☆'; star.setAttribute('aria-pressed',String(r.favorite)); star.setAttribute('aria-label',`${r.title} ${r.favorite ? '일반 링크로 이동' : '즐겨찾기 추가'}`); star.title = r.favorite ? '즐겨찾기 해제 · 일반 링크로 이동' : '즐겨찾기 추가'; row.insertBefore(star,row.querySelector('.record-meta'));
    const quick = document.createElement('div'); quick.className = 'row-quick-actions';
    quick.innerHTML = `<button type="button" data-action="row-open" data-id="${esc(r.id)}" title="새 탭에서 열기 (더블 클릭)" aria-label="${esc(r.title)} 새 탭에서 열기">↗</button><button type="button" data-action="row-menu" data-id="${esc(r.id)}" title="작업 메뉴 열기 (우클릭)" aria-label="${esc(r.title)} 작업 메뉴">⋯</button>`;
    row.append(quick);
  }
  updateCatalogSelection();
}
function catalogKinds() {
  const kinds = [['inbox','▱ 일반 링크'], ['favorites','★ 즐겨찾기 링크']];
  if (state.folderId) kinds.push(['saved-bookmarks','⚑ 북마크'], ['groups','⊞ 탭 묶음']);
  const tabs = document.createElement('div');
  tabs.className = 'catalog-kind-tabs';
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', state.folderId ? '폴더 항목 종류' : '링크 종류');
  tabs.innerHTML = kinds.map(([kind, label]) => {
    const active = state.view === kind;
    return `<button type="button" data-action="catalog-kind" data-kind="${kind}" aria-pressed="${active}" class="${active ? 'active' : ''}">${label}</button>`;
  }).join('');
  return tabs;
}
function showArchiveFolder() {
  $('#archive-pages', content)?.click();
  const tools = $('#library-tools', content);
  if (!tools) return;
  tools.open = true;
  const query = new URLSearchParams(location.search);
  query.set('panel', 'folder');
  history.replaceState(null, '', `?${query}`);
  tools.querySelector('summary').focus();
}
async function setCatalogFavorites(ids, value) {
  mouseMenu.hide();
  if (state.dirty && state.editor) await flushEditor();
  const items = ids.map(id => { const r = state.editor?.id === id ? state.editor : state.rows.find(r => r.id === id); if (!r) throw new Error('링크 목록을 새로고침하세요.'); return { id:r.id,rev:r.rev }; });
  const result = await rpc('setFavorites',{ items,value });
  if (state.editor && ids.includes(state.editor.id)) { clearTimeout(saveTimer); state.editor = null; state.dirty = false; }
  state.catalogSelection.clear(); await renderCatalog(); await refreshInit();
  toast(`${result.changed}개 링크를 ${value ? '즐겨찾기로' : '일반 링크로'} 옮겼습니다.`);
}
function openRecordMenu(record, x, y, source) {
  const bookmark = isBrowserBookmark(record);
  if (!bookmark && !state.catalogSelection.has(record.id)) { state.catalogSelection.clear(); state.catalogSelection.add(record.id); updateCatalogSelection(); }
  const links = bookmark ? [record] : selectedCatalogLinks(), ids = links.map(r => r.id);
  mouseMenu.open([
    { label: links.length > 1 ? `↗ 선택 링크 ${links.length}개 열기` : '↗ 새 탭에서 열기 (더블 클릭)', run: () => beginOpen(links) },
    { label: links.length > 1 ? `선택 URL ${links.length}개 복사 (Ctrl+C)` : 'URL 복사 (Ctrl+C)', run: () => copyToClipboard(copyText(links), `${links.length}개 URL 복사 완료`) },
    { label: '✎ 이름 · 메모 편집 (F2)', run: () => focusRecordRename(record.id) },
    ...(!bookmark ? [
      { label:`★ ${links.length}개 즐겨찾기로 이동`,run:() => setCatalogFavorites(ids,true) },
      { label:`▱ ${links.length}개 일반 링크로 이동`,run:() => setCatalogFavorites(ids,false) }
    ] : []),
    links.length > 1 && !bookmark
      ? { label: `선택 ${links.length}개 휴지통으로 이동 (Delete)`, danger: true, run: () => action('catalog-trash') }
      : { label: '이 링크를 휴지통으로 이동 (Delete)', danger: true, run: () => trashSavedRecord(record.id) }
  ], x, y, source);
}
function openFolderContextMenu(folderId, x, y, source) {
  const folder = state.init.folders.find(item => item.id === folderId);
  if (!folder) return;
  const picked = selectedFolders.has(folderId);
  mouseMenu.open([
    { label: '↗ 폴더 안 링크 모두 열기', run: async () => beginOpen(await rpc('folderTabs', { id: folderId }), { restore: true, skipExisting: true }) },
    { label: '✎ 폴더 이름 변경 (F2)', run: () => renameSidebarFolder(folderId) },
    { label: '+ 하위 폴더 만들기', run: () => createChildFolder(folderId) },
    { label: picked ? '☐ 합치기 선택에서 빼기' : '☑ 합치기 선택에 추가 (마우스 다중 선택)', run: () => { picked ? selectedFolders.delete(folderId) : selectedFolders.add(folderId); folderSelectionAnchor = folderId; drawFolderSelection(); } },
    { label: '폴더 삭제', danger: true, run: () => action('folder-remove', { dataset: { id: folderId } }) }
  ], x, y, source);
}
async function focusRecordRename(id) {
  await selectRecord(id);
  const titleInput = $('#editor input[name="title"]');
  if (titleInput) { titleInput.focus(); titleInput.select(); }
}
async function renameSidebarFolder(folderId) {
  const folder = state.init.folders.find(item => item.id === folderId);
  if (!folder) return;
  const saved = await editTitleDialog({
    heading: '폴더 이름 변경', label: '폴더 이름', title: folder.title,
    commit: ({ title }) => rpc('folder', { id: folder.id, updatedAt: folder.updatedAt, title })
  });
  if (saved) { await refreshInit(); if (isCatalog()) await renderCatalog(); toast('폴더 이름을 변경했습니다.'); }
}
async function createChildFolder(parentId) {
  const saved = await editTitleDialog({
    heading: '하위 폴더 만들기', label: '새 하위 폴더 이름', title: '',
    commit: ({ title }) => rpc('folder', { parentId, title })
  });
  if (saved) { folderExpanded.add(parentId); await refreshInit(); toast('하위 폴더를 만들었습니다.'); }
}
function recordContextMenu(event) {
  const folderBtn = event.target.closest('#folders [data-action=folder-view]');
  if (folderBtn) {
    event.preventDefault();
    const rect = folderBtn.getBoundingClientRect();
    return openFolderContextMenu(folderBtn.dataset.id, event.clientX || rect.left + 30, event.clientY || rect.bottom, folderBtn);
  }
  const tab=event.target.closest('[data-group-row]');
  if(tab&&!event.target.closest('textarea,input,select')){event.preventDefault();return openGroupTabMenu(Number(tab.dataset.groupRow),event.clientX,event.clientY);}
  if(event.target.closest('a[data-url-link]'))return;
  const row = event.target.closest('[data-record]'); if (!row) return;
  if (row.classList.contains('group-collection-row')) {
    event.preventDefault();
    return openSavedGroupMenu(row.querySelector('[data-action=group-collection-menu]'), event.clientX, event.clientY);
  }
  const record = catalogLinks().find(r => r.id === row.dataset.record); if (!record) return;
  event.preventDefault();
  const rect = row.getBoundingClientRect();
  openRecordMenu(record, event.clientX || rect.left+30, event.clientY || rect.top+30, row);
}
function renderEditor() {
  const target = $('#editor'); if (!target) return;
  const r = state.editor;
  target.closest('.detail-grid')?.classList.toggle('group-layout',r?.type==='group');
  if(state.view==='groups'){
    if(!r){target.classList.add('group-detail-empty');target.innerHTML='<div><span class="group-empty-icon" aria-hidden="true">▤</span><h2>어떤 작업을 이어갈까요?</h2><p>왼쪽 묶음을 선택하면 저장한 탭이 여기에 표시됩니다.<br>묶음의 불러오기·현재 탭 추가는 목록에서 바로 할 수 있어요.</p></div>';return;}
    target.classList.remove('group-detail-empty');target.innerHTML=groupEditor(r,state);$('#editor [data-group-memo-preview]').textContent=r.note||'메모 추가';updateGroupSelection(state);return;
  }
  if (!r) {
    if (state.view === 'saved-bookmarks') target.innerHTML = '<h2>북마크 상세</h2><p class="muted small">북마크를 선택하면 메모와 원래 추가 날짜를 볼 수 있어요.</p>';
    else target.innerHTML = `<h2>기억할 이유까지 함께</h2><p class="muted small">왼쪽 항목을 선택해 메모를 읽거나 수정하세요.</p><button data-action="new-link" class="full">${state.view === 'favorites' ? '+ 즐겨찾기 추가' : '+ URL 추가'}</button>`;
    return;
  }
  const group = r.type === 'group';
  target.innerHTML = `<div class="editor-title"><h2>${group ? '탭 묶음 메모' : r.id ? '링크 메모' : '새 링크 저장'}</h2><button class="icon-button" data-action="close-editor" aria-label="상세 닫기">×</button></div><form id="editor-form"><label>제목<input name="title" maxlength="200" value="${esc(r.title)}" required></label>${!group ? `<label>URL<input name="url" type="url" value="${esc(r.url)}" required></label>` : ''}${group?'<details class="group-main-note"><summary><strong>묶음 메모</strong><span data-group-memo-preview></span></summary>':''}<label>${group?'이 묶음에서 기억할 내용':'메모'}<textarea name="note" maxlength="10000" placeholder="왜 저장했는지, 다음에 할 일을 적어보세요.">${esc(r.note)}</textarea></label>${group?'</details>':''}${!group ? `<label>폴더<select name="folderId">${folderOptions(state.init.folders, r.folderId)}</select></label><label>태그<input name="tags" value="${esc((r.tags || []).join(', '))}" placeholder="쉼표로 구분"></label>` : ''}${r.id?'<button type="button" id="editor-reload" class="text-button" data-action="editor-reload" hidden>최신 저장 내용 불러오기</button>':''}<div id="save-status" class="small muted" aria-live="polite">${r.id ? '메모 변경은 잠시 후 자동 저장됩니다.' : '저장 버튼으로 새 항목을 보관하세요.'}</div><div class="toolbar"><button type="submit" class="primary">${r.id ? '변경 저장' : '링크 저장'}</button>${!r.deletedAt && !group ? '<button type="button" data-action="editor-open">링크 열기 ↗</button>' : ''}</div></form>${group ? `<hr>${groupTools(r,state)}` : ''}${r.id ? `<hr><div class="toolbar">${r.deletedAt ? '<button data-action="editor-restore">복원</button><button class="danger" data-action="editor-purge">영구 삭제</button>' : `${!group ? `<button data-action="editor-favorite">${r.favorite ? '즐겨찾기 해제' : '즐겨찾기'}</button><button data-action="editor-offline">페이지 파일 저장</button><button data-action="editor-archive">${r.archived ? '링크 목록으로 복귀' : '링크만 보관함으로'}</button>` : ''}<button class="danger" data-action="editor-delete">휴지통으로</button>`}</div>` : ''}`;
  if (group) {$('#editor [data-group-memo-preview]').textContent=r.note||'눌러서 메모를 작성하세요.';updateGroupSelection(state);}
  if (!group) {
    target.querySelector('[data-action=editor-delete]')?.replaceChildren('휴지통으로 이동');
    const bookmark = isBrowserBookmark(r), formToolbar = target.querySelector('#editor-form .toolbar');
    if (bookmark) {
      target.querySelector('[data-action=editor-favorite]')?.remove();
      target.querySelector('[data-action=editor-archive]')?.remove();
    } else {
      const label = document.createElement('label'); label.className = 'check favorite-choice';
      label.innerHTML = '<input type="checkbox" name="favorite" id="editor-favorite-choice">★ 즐겨찾기로 저장';
      label.querySelector('input').checked = !!r.favorite;
      formToolbar.before(label);
    }
    if (bookmark || r.sourcePath || r.sourceAddedAt || r.sourceModifiedAt) {
      const origin = document.createElement('div');
      origin.className = 'small muted bookmark-origin';
      const entries = [`원본 북마크 폴더 · ${r.sourcePath || '최상위'}`,
        `원래 추가 · ${r.sourceAddedAt ? bookmarkDateText(r.sourceAddedAt) : '날짜 정보 없음'}`];
      if (r.sourceModifiedAt) entries.push(`원래 수정 · ${bookmarkDateText(r.sourceModifiedAt)}`);
      if (r.createdAt) entries.push(`URL 서랍에 저장 · ${bookmarkDateText(r.createdAt)}`);
      for (const text of entries) { const line = document.createElement('p'); line.textContent = text; origin.append(line); }
      formToolbar.before(origin);
    }
  }
}
function editorData() {
  const form = $('#editor-form'); if (!form) return state.editor;
  const fields = Object.fromEntries(new FormData(form));
  if (typeof fields.tags === 'string') fields.tags = fields.tags.split(',').map(t => t.trim()).filter(Boolean);
  if (form.elements.favorite) fields.favorite = form.elements.favorite.checked;
  return { ...state.editor, ...fields, tabs: state.editor.tabs };
}
function saveEditor(automatic = false) {
  const epoch=editorEpoch;
  const next = saving.catch(() => {}).then(() => epoch===editorEpoch ? saveEditorNow(automatic) : undefined).catch(error=>{
    if(epoch===editorEpoch){const status=$('#save-status');if(status)status.textContent=`저장 실패 · ${error.message}`;if($('#editor-reload'))$('#editor-reload').hidden=false;}
    throw error;
  });
  saving = next; return next;
}
async function flushEditor(){
  const epoch=editorEpoch;
  await saving.catch(()=>{});
  while(epoch===editorEpoch && state.dirty && state.editor)await saveEditor(true);
  return epoch===editorEpoch;
}
async function leaveEditor(){
  await saving.catch(()=>{});
  if(state.dirty && state.editor && !state.editor.id)return confirm('작성 중인 새 항목을 닫을까요? 저장하지 않은 내용은 지워집니다.');
  return flushEditor();
}
async function saveEditorNow(automatic = false) {
  clearTimeout(saveTimer);
  if (!state.editor || !$('#editor-form')) return;
  const r = editorData(), sequence = editSequence,epoch=editorEpoch;
  const form = $('#editor-form');
  if (!automatic && !form.reportValidity()) return;
  const status = $('#save-status'); if (status) status.textContent = '저장 중…';
  const result = await rpc('save', { record: r });
  if(epoch!==editorEpoch)return;
  if (result.duplicate) {
    if (automatic) throw new Error('이미 저장한 URL입니다. 기존 항목을 열어 확인하세요.');
    if (confirm(`이미 저장한 링크입니다: ${result.duplicate.title}\n기존 항목을 편집할까요? (취소하면 별도 저장 여부를 선택합니다.)`)) { state.editor = await rpc('get', { id: result.duplicate.id }); state.dirty = false; renderEditor(); return; }
    if (!confirm('같은 URL을 별도 항목으로 저장할까요?')) {
      if (status?.isConnected) status.textContent = '기존 링크는 변경하지 않았습니다.';
      state.dirty = true;
      return;
    }
    const separate = await rpc('save', { record: r, forceDuplicate: true }); state.editor = separate.record;
  } else {
    const latest = editorData();
    const sourceTabs = sequence === editSequence ? r.tabs : latest.tabs;
    state.editor = sequence === editSequence ? result.record : { ...result.record, ...latest, id: result.record.id, rev: result.record.rev, updatedAt: result.record.updatedAt };
    if (state.editor?.type === 'group' && sourceTabs && state.editor.tabs?.length === sourceTabs.length) {
      state.editor.tabs = state.editor.tabs.map((tab, index) => sourceTabs[index]?._undo ? { ...tab, _undo: sourceTabs[index]._undo } : tab);
    }
  }
  state.dirty = sequence !== editSequence;
  const { tabs: savedTabs, note: savedNote, ...savedMeta } = state.editor;
  state.rows = state.rows.map(r => r.id === savedMeta.id ? { ...savedMeta, snippet:(savedNote || '').slice(0,130), tabCount:savedTabs?.length || 0 } : r);
  if (status?.isConnected) status.textContent = state.dirty ? '추가 변경 저장 대기…' : `저장 완료 · ${dateText(Date.now())}`;
  if($('#editor-reload'))$('#editor-reload').hidden=true;
  if (!automatic && !state.dirty) {
    const saved = state.editor;
    if (saved.type === 'link' && ['inbox','favorites'].includes(state.view) && saved.favorite !== (state.view === 'favorites')) { await navigate(saved.favorite ? 'favorites' : 'inbox',state.folderId,{skipEditor:true}); state.editor = saved; }
    renderEditor(); toast(saved.favorite ? '즐겨찾기에 저장했습니다.' : '저장했습니다.'); await renderCatalog();
  }
  await refreshInit();
}
async function selectRecord(id) {
  const request=++recordRequest,view=viewEpoch;
  if(!await leaveEditor() || request!==recordRequest || view!==viewEpoch)return;
  const record=await rpc('get',{id});if(request!==recordRequest||view!==viewEpoch)return;
  editorEpoch++;state.editor = record; state.dirty = false; state.groupShown = 50; state.groupQuery='';state.groupScope=''; state.groupFullUrls=false; state.groupTarget='';state.groupUndo=null;state.groupPast=[];state.groupFuture=[];
  state.groupSelection = new Set(state.editor.tabs?.map((_, i) => i) || []); renderEditor(); markOpenTabs();
  document.querySelectorAll('[data-record]').forEach(row => row.classList.toggle('selected', row.dataset.record === id));
}
async function reloadEditor(){
  if(!state.editor?.id)return;
  if(state.dirty&&!confirm('작성 중인 내용 대신 최신 저장 내용을 불러올까요? 필요한 메모는 먼저 복사해두세요.'))return;
  const id=state.editor.id,request=++recordRequest,view=viewEpoch;
  const record=await rpc('get',{id});if(request!==recordRequest||view!==viewEpoch)return;
  editorEpoch++;clearTimeout(saveTimer);state.editor=record;state.dirty=false;state.groupUndo=null;state.groupQuery='';state.groupScope='';state.groupShown=50;
  state.groupSelection=new Set(record.tabs?.map((_,i)=>i)||[]);renderEditor();toast('최신 저장 내용을 불러왔습니다.');
}
function tabRows(rows, source) {
  return rows.slice(state.page * 50, (state.page + 1) * 50).map((r, offset) => {
    const i = state.page * 50 + offset;
    return `<div class="tab-row"><label class="check"><input type="checkbox" data-select-index="${i}" ${state.selection.has(i) ? 'checked' : ''}><span class="record-text"><span class="record-title">${esc(r.title)}</span><span class="record-sub">${urlLink(r.url)}${r.sourcePath ? ` · ${esc(r.sourcePath)}` : ''}</span>${source === 'bookmarks' && r.sourceAddedAt ? `<span class="record-sub bookmark-added">원래 추가 · ${bookmarkDateText(r.sourceAddedAt)}</span>` : ''}</span></label><button data-action="single-open" data-index="${i}" data-source="${source}">열기 ↗</button></div>`;
  }).join('');
}
function selectionToolbar() { return '<div class="toolbar"><button data-action="select-all">전체 선택</button><button data-action="select-none">선택 해제</button><span id="selection-count" class="small muted"></span></div>'; }
function paging(count) { return pagination(state.page, count, 'tab-prev', 'tab-next'); }
function updateSelectionCount() {
  if ($('#selection-count')) $('#selection-count').textContent = `${state.rows.length}개 중 ${state.selection.size}개 선택`;
  for (const button of document.querySelectorAll('[data-selection-required]')) {
    button.disabled = state.selection.size === 0;
  }
  if (state.view === 'bookmarks') updateBookmarkImportButton();
}
async function renderTabs(keep = false) {
  const token=++renderToken;
  const selectedIds=new Set(state.rows.filter((_,i)=>state.selection.has(i)).map(row=>row.id));
  const all = keep ? state.tabAll : false;
  const result = await rpc('tabs', { baseWindowId: state.baseWindowId, all });
  if(token!==renderToken)return;
  state.tabResult = result; state.tabAll = all; state.rows = result.rows;
  if (!keep) state.selection = new Set(state.rows.map((_, i) => i));
  else state.selection=new Set(state.rows.flatMap((row,i)=>selectedIds.has(row.id)?[i]:[]));
  state.page=Math.min(state.page,Math.max(0,Math.ceil(state.rows.length/50)-1));
  content.innerHTML = `<section class="panel"><div class="tabs-toolbar"><div class="toolbar"><select id="tab-scope" aria-label="탭 범위"><option value="current" ${!all ? 'selected' : ''}>현재 창</option><option value="all" ${all ? 'selected' : ''}>모든 일반 창</option></select><button data-action="refresh-tabs">새로고침</button></div><div class="toolbar"><button data-action="copy-tab-range">범위 전체 URL 복사</button><button data-action="copy-selection" data-selection-required>선택 URL 복사</button><button class="primary" data-action="save-tabs" data-selection-required>선택 탭 묶음 저장</button></div></div>${selectionToolbar()}<p class="small muted">원래 탭은 닫지 않습니다. ${result.excluded.length ? `지원하지 않는 주소 ${result.excluded.length}개 제외.` : ''}</p><div class="list">${tabRows(state.rows, 'tabs') || '<div class="empty"><h2>보관할 탭이 없어요.</h2><p>HTTP(S) 페이지를 연 뒤 새로고침하세요.</p></div>'}</div>${paging(state.rows.length)}</section>`;
  updateSelectionCount();
}
async function renderRecovery() {
  const token=++renderToken;
  const data = await rpc('recovery');
  if(token!==renderToken)return;
  content.innerHTML = `<div class="notice"><span>복구본을 클릭해 URL을 확인하고 필요한 탭만 복원하세요.</span><div class="toolbar"><button data-action="dismiss-offer">복구 안내 닫기</button><button class="primary" data-action="checkpoint">지금 전체 탭 저장</button></div></div>${data.rows.length ? `<div class="list recovery-list">${data.rows.map((r,i)=>recoveryCard(r,i,data.offeredId)).join('')}</div>` : '<div class="empty"><h2>아직 복구본이 없어요.</h2><p>종료 전 전체 탭 저장을 누르면 다음에 다시 열 수 있습니다.</p></div>'}<p class="small muted" style="margin-top:18px">복원은 URL을 새로 여는 기능입니다. 웹사이트의 입력 내용·로그인·뒤로 가기 기록은 보관하지 않습니다. 복원 시 첫 20개까지만 열고 나머지는 계속 열기를 선택하세요.</p>`;
  installRecoveryPreview(content.querySelector('.recovery-list'),beginOpen);
}
async function renderSessions() {
  const token=++renderToken;
  const allowed = await chrome.permissions.contains({ permissions: ['sessions'] });
  if(token!==renderToken)return;
  content.innerHTML = '<div id="closed-history"></div>';
  const history = $('#closed-history');
  await mountClosedNote(content, allowed);
  if (token !== renderToken) return;
  if (!allowed) { history.innerHTML = '<section class="empty"><h2>브라우저의 최근 기록 보기</h2><p>허용하면 브라우저가 제공하는 최근 25개 탭·창 항목을 볼 수 있어요. 전체 방문 기록은 수집하지 않습니다.</p><button data-action="allow-sessions" class="primary">브라우저 최근 기록 허용</button></section>'; return; }
  const sessions=await rpc('sessions');if(token!==renderToken)return;state.sessions=sessions;
  history.innerHTML = `<div class="toolbar"><button data-action="refresh-sessions">새로고침</button></div><p class="result-count">${state.sessions.length}개 항목 · 브라우저 최근 기록이 지워지면 이 목록만 사라집니다.</p><div class="list">${state.sessions.map((s, i) => `<div class="recovery-card"><div><h3>${esc(s.title)}</h3><p>${s.tabs.length}개 탭 · ${dateText(s.createdAt)}</p></div><div class="toolbar"><button data-action="session-open" data-index="${i}">다시 열기</button><button data-action="session-save" data-index="${i}" class="primary">메모해서 보관</button></div></div>`).join('') || '<div class="empty"><h2>최근 닫은 탭이 없어요.</h2><p>오래 보관할 탭은 모든 창 복구본 저장을 이용하세요.</p></div>'}</div>`;
}
async function renderBookmarks() {
  const token = ++renderToken, fromFile = state.bookmarkMode === 'file';
  const file = state.bookmarkFile;
  const guideOpen = $('#bookmark-export-guide')?.open;
  content.innerHTML = `<div class="bookmark-sources catalog-kind-tabs" role="group" aria-label="북마크 가져올 곳">
    <button data-action="bookmark-source" data-mode="file" aria-pressed="${fromFile}" class="${fromFile ? 'active' : ''}">다른 브라우저 · HTML 파일</button>
    <button data-action="bookmark-source" data-mode="current" aria-pressed="${!fromFile}" class="${!fromFile ? 'active' : ''}">현재 브라우저</button>
    <button data-action="bookmark-library">저장한 북마크 보기 ↗</button>
  </div><section id="bookmark-source" class="panel bookmark-source" aria-label="북마크 원본"></section><div id="bookmark-preview"></div>`;
  const source = $('#bookmark-source');
  if (fromFile) {
    source.innerHTML = `<h2>북마크 HTML 파일</h2>
      <p>Chrome, Edge, Brave, 웨일, Firefox 등에서 내보낸 북마크 파일을 선택하세요.</p>
      <button class="primary" data-action="bookmark-pick-file" aria-describedby="bookmark-file-status">${file ? '다른 파일 선택' : 'HTML 파일 선택'}</button>
      <input id="bookmark-file" type="file" accept=".html,.htm,text/html" hidden>
      <p id="bookmark-file-status" class="small ${file?.error ? 'bookmark-error' : 'muted'}" role="status"></p>
      <progress id="bookmark-file-progress" aria-label="북마크 파일 읽기 진행률" ${file?.loading ? '' : 'hidden'}></progress>
      <details id="bookmark-export-guide" ${guideOpen ? 'open' : ''}><summary>브라우저에서 HTML로 내보내는 방법</summary><ul>
        <li>Chrome · 북마크 관리자 → 메뉴(⋮) → 북마크 내보내기</li>
        <li>Edge · 즐겨찾기 → 추가 옵션(⋯) → 즐겨찾기 내보내기</li>
        <li>Brave · 북마크 관리자 → 메뉴(⋮) → 내보내기</li>
        <li>웨일 · 북마크 관리자 → 메뉴(⋮) → 북마크 내보내기</li>
        <li>Firefox · 북마크 관리 → 가져오기 및 백업 → HTML로 북마크 내보내기</li>
      </ul></details>`;
    const status = $('#bookmark-file-status');
    if (!file) status.hidden = true;
    else if (file.loading) {
      status.textContent = `${file.name} 읽는 중…`;
      const progress = $('#bookmark-file-progress');
      progress.max = file.size || 1;
      progress.value = file.read;
    }
    else if (file.error) status.textContent = file.error;
    else status.textContent = `${file.name} · 가져올 수 있는 링크 ${file.rows.length.toLocaleString()}개 · 원본 폴더 ${file.folderPaths.length.toLocaleString()}개${file.skipped ? ` · 지원하지 않는 주소 ${file.skipped.toLocaleString()}개 제외` : ''}`;
  } else {
    source.innerHTML = '<p role="status">현재 브라우저 북마크를 확인하는 중…</p>';
    const allowed = await chrome.permissions.contains({ permissions: ['bookmarks'] });
    if (token !== renderToken) return;
    if (!allowed) {
      source.innerHTML = '<h2>현재 브라우저의 북마크</h2><p>권한을 허용하면 이 브라우저 프로필의 북마크를 미리 볼 수 있어요.</p><button class="primary" data-action="allow-bookmarks">북마크 접근 허용</button>';
      return;
    }
    if (!state.bookmarks) {
      const rows = await rpc('bookmarks');
      if (token !== renderToken) return;
      state.bookmarks = rows;
    }
    source.innerHTML = `<h2>현재 브라우저의 북마크</h2><p>가져올 수 있는 링크 ${state.bookmarks.length.toLocaleString()}개</p>`;
  }

  const rows = fromFile ? file?.rows : state.bookmarks;
  const preview = $('#bookmark-preview');
  if (!rows) return;
  if (!rows.length) {
    preview.innerHTML = '<section class="empty"><h2>가져올 웹 주소가 없어요.</h2><p>http:// 또는 https://로 시작하는 북마크를 가져올 수 있어요.</p></section>';
    return;
  }
  preview.innerHTML = `<section class="panel bookmark-preview" aria-label="북마크 미리보기">
    <div class="bookmark-save"><div><h2>북마크 탭에 저장</h2><p class="small muted">${fromFile ? '전체를 가져오거나 필요한 북마크만 체크하세요. 원래 추가 날짜도 함께 저장합니다.' : '필요한 북마크를 체크하면 원래 추가 날짜와 함께 저장합니다.'}</p></div>
    <div class="toolbar"><label class="bookmark-folder">저장 폴더 <select id="bookmark-folder">${folderOptions(state.init.folders, state.bookmarkFolder)}</select></label>
    ${fromFile ? `<label class="check"><input type="checkbox" id="bookmark-keep-folders" ${(state.bookmarkKeepFolders ?? state.init.settings.preserveBookmarkFolders) ? 'checked' : ''}>원본 폴더 구조 유지</label>` : ''}
    <button class="primary" data-action="bookmark-import">가져오기</button></div></div>
    <div class="bookmark-result" hidden><p role="status"></p><progress aria-label="북마크 가져오기 진행률" hidden></progress><button data-action="bookmark-import-location" hidden>북마크 탭 열기 ↗</button></div>
    <div class="list-toolbar"><input id="bookmark-search" type="search" placeholder="제목 · URL · 원본 폴더 검색" aria-label="북마크 검색" value="${esc(state.q)}">
    <select id="bookmark-sort" aria-label="북마크 정렬"><option value="source">원래 순서</option><option value="recent">원래 추가 최신순</option><option value="oldest">원래 추가 오래된순</option></select></div>
    ${selectionToolbar()}<div id="bookmark-rows"></div></section>`;
  $('#bookmark-sort').value = state.bookmarkSort || 'source';
  renderBookmarkRows();
  renderBookmarkImportStatus();
}

function updateBookmarkImportButton() {
  const button = $('[data-action=bookmark-import]');
  if (!button) return;
  const file = state.bookmarkMode === 'file', selected = state.selection.size, running = bookmarkImportRunning();
  const count = selected || (file ? state.rows.length : 0);
  button.disabled = running || !count;
  const scope = selected || !file ? '선택' : state.q.trim() ? '검색 결과' : '전체';
  button.textContent = running ? '가져오는 중…' : count ? `${scope} ${count.toLocaleString()}개 가져오기` : `${scope} 가져오기`;
}

function renderBookmarkImportStatus() {
  if (state.view !== 'bookmarks') return;
  const job = state.bookmarkImport, running = bookmarkImportRunning();
  for (const control of content.querySelectorAll('[data-action=bookmark-source], [data-action=bookmark-pick-file], #bookmark-folder, #bookmark-keep-folders')) {
    control.disabled = running;
  }
  updateBookmarkImportButton();
  const result = $('.bookmark-result');
  if (!result || !job || job.mode !== state.bookmarkMode) return;
  result.hidden = false;
  result.dataset.state = job.phase;
  result.querySelector('p').textContent = job.message;
  const progress = result.querySelector('progress');
  progress.hidden = !running;
  progress.max = job.total;
  progress.value = job.processed;
  const open = result.querySelector('button');
  open.hidden = running || job.processed === 0;
  open.textContent = job.destinationId ? '저장 폴더 열기 ↗' : '북마크 탭 열기 ↗';
}

function renderBookmarkRows() {
  const rows = state.bookmarkMode === 'file' ? state.bookmarkFile.rows : state.bookmarks;
  const query = state.q.trim().toLowerCase();
  state.rows = query ? rows.filter(r => `${r.title} ${r.url} ${r.sourcePath}`.toLowerCase().includes(query)) : rows;
  if (state.bookmarkSort && state.bookmarkSort !== 'source') {
    const direction = state.bookmarkSort === 'recent' ? -1 : 1;
    state.rows = [...state.rows].sort((a, b) => Number(!a.sourceAddedAt) - Number(!b.sourceAddedAt) || direction * ((a.sourceAddedAt || 0) - (b.sourceAddedAt || 0)));
  }
  $('#bookmark-rows').innerHTML = state.rows.length
    ? `<div class="list">${tabRows(state.rows, 'bookmarks')}</div>${paging(state.rows.length)}`
    : '<p class="bookmark-no-results small muted">검색에 맞는 북마크가 없습니다.</p>';
  updateSelectionCount();
}

async function loadBookmarkFile(file) {
  if (bookmarkImportRunning()) return;
  state.bookmarkImport = null;
  const focusPreview = document.activeElement === $('[data-action=bookmark-pick-file]');
  state.bookmarkFile?.controller?.abort();
  const controller = new AbortController();
  const preview = { name: file.name, size: file.size, read: 0, loading: true, controller };
  state.bookmarkFile = preview;
  resetBookmarkSelection();
  await renderBookmarks();
  try {
    Object.assign(preview, await readBookmarkFile(file, {
      signal: controller.signal,
      onProgress(read) {
        preview.read = read;
        if (state.bookmarkFile === preview) {
          const progress = $('#bookmark-file-progress');
          if (progress) progress.value = read;
        }
      }
    }));
  }
  catch (error) { preview.error = error.message; }
  finally { preview.loading = false; delete preview.controller; }
  if (state.bookmarkFile === preview && state.view === 'bookmarks' && state.bookmarkMode === 'file') {
    await renderBookmarks();
    if (focusPreview && document.activeElement === document.body) ($('#bookmark-search') || $('[data-action=bookmark-pick-file]'))?.focus({ preventScroll: true });
  }
}

function resetBookmarkSelection() {
  state.page = 0;
  state.q = '';
  state.rows = [];
  state.selection.clear();
}

async function importSelectedBookmarks() {
  if (bookmarkImportRunning()) return;
  const fromFile = state.bookmarkMode === 'file';
  const source = state.bookmarkMode;
  const rows = fromFile && !state.selection.size ? state.rows : selectedRows();
  if (!rows.length) return;
  const folderId = $('#bookmark-folder').value;
  const preserveFolders = Boolean($('#bookmark-keep-folders')?.checked);
  const extraFolders = preserveFolders && rows.length === state.bookmarkFile.rows.length ? state.bookmarkFile.folderPaths : [];
  const job = { mode: state.bookmarkMode, phase: 'running', total: rows.length, processed: 0, message: `${rows.length.toLocaleString()}개 중 0개 처리` };
  state.bookmarkImport = job;
  renderBookmarkImportStatus();
  let added = 0, skipped = 0, updated = 0, foldersAdded = 0, elsewhere = 0, failure;
  try {
    const batchSize = 500;
    for (let start = 0; start < rows.length; start += batchSize) {
      const links = rows.slice(start, start + batchSize).map(({ url, title, sourcePath, sourceFolders, sourceAddedAt, sourceModifiedAt }) =>
        ({ url, title, sourcePath, sourceAddedAt, sourceModifiedAt, ...(preserveFolders ? { sourceFolders } : {}) }));
      const saved = await rpc('importLinks', { links, source, folderId, preserveFolders });
      added += saved.added;
      skipped += saved.skipped;
      updated += saved.updated;
      foldersAdded += saved.foldersAdded;
      elsewhere += saved.elsewhere;
      job.processed = added + skipped + updated;
      job.message = `${job.total.toLocaleString()}개 중 ${job.processed.toLocaleString()}개 처리`;
      renderBookmarkImportStatus();
    }
    if (extraFolders.length) {
      job.message = '원본 폴더 구조를 마무리하는 중…';
      renderBookmarkImportStatus();
    }
    for (let start = 0; start < extraFolders.length; start += batchSize) {
      const saved = await rpc('importLinks', { links: [], folderId, preserveFolders, folderPaths: extraFolders.slice(start, start + batchSize) });
      foldersAdded += saved.foldersAdded;
    }
  } catch (error) {
    failure = error;
  }
  const alreadySaved = !failure && skipped === job.total;
  const summary = alreadySaved ? `이미 저장되어 있습니다. 중복 ${skipped.toLocaleString()}개 건너뜀`
    : `${added.toLocaleString()}개 저장 · 중복 ${skipped.toLocaleString()}개 건너뜀${updated ? ` · 원래 날짜 ${updated.toLocaleString()}개 보완` : ''}`;
  const folders = foldersAdded ? ` · 폴더 ${foldersAdded.toLocaleString()}개 생성` : '';
  job.destinationId = job.processed > elsewhere ? folderId : '';
  const destinationName = state.init.folders.find(folder => folder.id === job.destinationId)?.title;
  const location = `${destinationName ? ` · 저장 위치 ${destinationName}` : ''}${elsewhere ? ` · 다른 폴더에 이미 있던 북마크 ${elsewhere.toLocaleString()}개` : ''}`;
  const remaining = job.total - job.processed;
  const pending = remaining ? ` · ${remaining.toLocaleString()}개 미처리` : ' · 원본 폴더 저장 미완료';
  job.phase = failure ? 'failed' : 'complete';
  job.message = failure ? `${summary}${folders}${location}${pending}. ${failure.message}` : `${summary}${folders}${location}`;
  renderBookmarkImportStatus();
  toast(job.message, !!failure);
  await refreshInit();
}
function renderOpeningSettings() {
  const config = openingSettings(state.init.settings);
  content.innerHTML = `<section class="panel opening-settings">
    <h2>열 위치와 속도</h2>
    <p>링크와 탭 묶음을 열 때 사용할 기본 위치를 정합니다.</p>
    <form id="opening-settings-form">
      <label>기본 열기 위치<select name="openTarget">${openTargetOptions(config.openTarget)}</select></label>
      <p class="small muted">기존 웹 탭 사용을 선택하면 열 때 사용할 탭을 고를 수 있습니다.</p>
      <label>탭 사이 간격 (초)<input name="delay" type="number" min="0.25" max="10" step="0.25" value="${config.tabDelayMs / 1000}" required></label>
      <label>한 번에 열 개수<input name="batch" type="number" min="1" max="5" step="1" value="${config.tabBatch}" required></label>
      <label class="check"><input name="wait" type="checkbox" ${config.waitForTabLoad ? 'checked' : ''}>이전 탭의 로딩이 끝난 뒤 다음 탭 열기</label>
      <p class="small muted">한 번에 1개일 때만 로딩을 기다립니다. 2~5개는 같은 간격마다 그 개수만큼 이어서 엽니다. 로딩이 오래 걸리면 최대 ${TAB_LOAD_TIMEOUT_MS / 1000}초 후 다음 묶음을 엽니다. 변경 사항은 다음에 시작하는 작업부터 적용됩니다.</p>
      <button class="primary" type="submit">설정 저장</button>
    </form>
  </section>`;
  const form = $('#opening-settings-form');
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    try {
      await rpc('settings', {openTarget: form.elements.openTarget.value, tabDelayMs: form.elements.delay.valueAsNumber * 1000, waitForTabLoad: form.elements.wait.checked, tabBatch: form.elements.batch.valueAsNumber});
      await refreshInit();
      toast('탭 열기 설정을 저장했습니다.');
    } catch (error) { toast(error.message, true); }
    finally { button.disabled = false; }
  };
}
async function renderSettings() {
  const config = state.init.settings;
  const settingRow = (key, title, detail) => `<div class="setting-row"><div><strong>${title}</strong><p id="setting-${key}-help">${detail}</p></div><input type="checkbox" role="switch" data-setting="${key}" aria-label="${title}" aria-describedby="setting-${key}-help" ${config[key] ? 'checked' : ''}></div>`;
  content.innerHTML = `<div class="settings-layout"><div class="settings-col settings-col-left"><section class="panel"><h2>서랍 열기와 시작</h2>
    ${settingRow('multipleDrawerTabs','서랍 여러 개 열기','켜면 확장 팝업에서 열 때마다 새 탭을 만듭니다. 끄면 이미 열린 서랍을 다시 사용합니다.')}
    ${settingRow('autoStart','자동 시작','브라우저를 시작하거나 확장을 새로고침할 때 아래 두 복구 설정을 적용합니다.')}
    ${settingRow('startupPrompt','시작 시 복구 화면 열기','자동 시작을 켠 상태에서 이전 저장본이 있으면 복구 화면을 한 번 엽니다.')}
    ${settingRow('autoRestore','시작 시 자동으로 탭 복원','자동 시작을 켠 상태에서 이미 열린 주소를 건너뛰고 첫 20개까지 순차적으로 엽니다.')}
    <div class="setting-row"><div><strong>크리스마스 시즌 테마 자동 적용</strong><p id="setting-season-help">12월 24~25일에 크리스마스 컬러와 은은한 눈 효과를 적용하고, 12월 26일에 원래 테마로 자동 복구합니다.</p></div><input type="checkbox" role="switch" id="setting-season-theme" aria-label="크리스마스 시즌 테마 자동 적용" aria-describedby="setting-season-help" checked></div>
    <hr><h3>탭 저장과 공간</h3>
    ${settingRow('automatic','자동 복구본 저장','탭이 바뀔 때 저장본을 갱신합니다. 최대 3세대, 전체 복구 데이터 3MB 이내입니다.')}
    <p class="small muted">${sizeText(state.init.used)} / ${sizeText(state.init.limit)} 사용 중. 이름 붙인 링크·탭 묶음은 자동 삭제하지 않습니다.</p><p class="small muted">삭제는 휴지통으로 이동합니다. 공간 확보가 필요하면 휴지통에서 영구 삭제하세요.</p><div class="toolbar"><button data-action="go-trash">휴지통 열기</button><button type="button" data-action="go-about">프로그램 정보 · 후원</button></div></section></div><div class="settings-col settings-col-right"><section class="panel"><h2>백업과 가져오기</h2><p class="small muted">링크·메모·폴더·탭 묶음·휴지통을 JSON으로 보관합니다. 확장을 제거하기 전에 백업하세요.</p><div class="toolbar"><button data-action="export" class="primary">전체 JSON 백업</button><button data-action="export-txt">보관함 URL을 TXT로</button></div><hr><h3>JSON 백업 가져오기</h3><p class="small muted">URL 서랍 v1 형식 · 최대 ${sizeText(LIMITS.backup)}. 기존 데이터에 병합하며 같은 URL은 기본적으로 건너뜁니다.</p><label>백업 파일 선택<input type="file" id="import-file" accept="application/json,.json"></label><div id="import-preview" class="small" aria-live="polite"></div><button data-action="import-apply" id="import-apply" disabled style="margin-top:15px">검토한 항목 병합</button><hr><h3>데이터 범위</h3><p class="small muted">브라우저 내부 IndexedDB에 저장합니다. 방문 기록을 삭제해도 유지되지만 확장을 제거하거나 프로필 데이터를 초기화하면 사라집니다. 쿠키는 수집하지 않습니다. 페이지 파일 보관을 직접 실행할 때만 해당 페이지와 허용한 리소스를 읽어 디스크에 저장합니다.</p></section></div></div>`;
  const leftCol = content.querySelector('.settings-col-left');
  const rightPanel = content.querySelector('.settings-col-right > section');
  const manifest = chrome.runtime.getManifest();
  const about = document.createElement('details');
  about.className = 'drawer-about';
  about.innerHTML = `<summary>URL 서랍 정보 <span>v${esc(manifest.version)}</span></summary>
    <div class="drawer-about-body">
      <strong>업데이트 내역</strong>
      <p>12월 24~25일에 자동 적용되고 12월 26일 원래 테마로 복구되는 크리스마스 시즌 테마와 프로그램 정보 탭, 단축키·마우스 조작 개선을 추가했습니다.</p>
      <p>${manifest.oauth2 ? 'Google Drive에서 기기 간 추가형 동기화를 켜고, 저장한 링크의 중복을 직접 검사할 수 있습니다.' : '로컬 JSON 파일로 저장한 링크와 탭 묶음을 백업하고 복원할 수 있습니다.'}</p>
      <p>탭 복구본에서 주소를 검색하고 필요한 탭만 선택해 열 수 있습니다.</p>
      <a href="privacy.html" target="_blank" rel="noopener noreferrer">개인정보와 데이터 보관 안내</a>
      <div class="drawer-support">
        <a href="https://buymeacoffee.com/m2m0ryc1oud" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">개발자에게 커피 한 잔 보내기 ↗</a>
        <small>Buy Me a Coffee에서 자율 후원할 수 있습니다. 후원 여부는 기능 이용에 영향을 주지 않습니다.</small>
      </div>
    </div>`;
  leftCol.querySelector('section').append(about);
  const seasonToggle = $('#setting-season-theme');
  if (seasonToggle) {
    const storedSeason = await chrome.storage.local.get(SEASON_THEME_STORAGE_KEY).catch(() => ({}));
    seasonToggle.checked = !storedSeason?.[SEASON_THEME_STORAGE_KEY];
    seasonToggle.onchange = async () => {
      await chrome.storage.local.set({ [SEASON_THEME_STORAGE_KEY]: !seasonToggle.checked });
      toast(seasonToggle.checked ? '크리스마스 시즌 테마 자동 적용을 켰습니다.' : '시즌 테마를 끄고 기본 테마로 전환했습니다.');
    };
  }
  await mountBackupTools(rightPanel,{
    settings: state.init.settings,backupFailed:state.init.backupStatus?.ok===false,
    beginOpen,refreshInit,onImported:async()=>{
      document.querySelector('.context-menu-settings')?.remove();
      mountContextMenuSettings(leftCol, state.init.settings.contextMenus);
    },onBrowserCleared:async()=>{
      state.editor=null;state.dirty=false;state.importRaw=null;state.job=null;state.catalogSelection.clear();state.groupCatalogSelection.clear();state.groupDeleteUndo=null;
      await refreshInit();await renderSettings();await refreshJob();
    }
  });
  mountContextMenuSettings(leftCol, config.contextMenus);
  const archiveLink = document.createElement('section');
  archiveLink.className = 'panel settings-archive-link';
  archiveLink.innerHTML = '<h2>저장한 페이지</h2><p class="small muted">오프라인 보관 폴더를 연결하거나 다른 PC로 이전할 수 있습니다.</p><button type="button" data-action="go-archive-folder">저장 폴더 관리 및 PC 이전</button>';
  leftCol.append(archiveLink);
}
function renderAbout() {
  const manifest = chrome.runtime.getManifest();
  const shortcuts = [
    ['현재 목록 전체 선택', ['Ctrl', 'A']],
    ['목록 위 · 아래 이동 (Shift로 범위 선택)', ['↑', '↓']],
    ['선택한 링크 · 폴더 이름 바꾸기', ['F2']],
    ['선택한 항목 휴지통으로 이동', ['Delete']],
    ['선택한 링크 URL 복사', ['Ctrl', 'C']],
    ['선택한 링크 새 탭에서 열기', ['Ctrl', 'Enter']],
    ['현재 화면 검색창으로 바로 이동', ['/']],
    ['직전 작업 되돌리기', ['Ctrl', 'Z']],
    ['메뉴 닫기 · 선택 해제 · 편집기 닫기', ['Esc']],
    ['마우스만으로 작업하기', ['더블 클릭 열기', '우클릭 / ⋯ 메뉴']],
  ];
  content.innerHTML = `<div class="about-layout">
    <section class="panel">
      <div class="about-hero">
        <h2>URL 서랍</h2>
        <div class="about-badges"><span class="pill">v${esc(manifest.version)}</span><span class="pill">GPL-3.0-only</span></div>
      </div>
      <p class="small muted">URL·메모·탭 복원과 로컬 아카이브 서랍. 개발자 서버로 사용자 자료를 전송하지 않으며 모든 데이터는 브라우저와 연결한 로컬 폴더에 보관합니다.</p>
      <div class="support-card">
        <h3>☕ 개발자 후원하기</h3>
        <p>URL 서랍이 유용하셨다면 Buy Me a Coffee로 자율 후원하실 수 있습니다. 후원 여부는 모든 기능 이용에 영향을 주지 않습니다.</p>
        <a class="support-cta" href="https://buymeacoffee.com/m2m0ryc1oud" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">개발자에게 커피 한 잔 보내기 ↗</a>
      </div>
      <div class="about-links">
        <a href="privacy.html" target="_blank" rel="noopener noreferrer">개인정보와 데이터 보관 안내</a>
        <a href="https://discord.gg/WveRBwKKDt" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">Discord 피드백 · 문의 ↗</a>
        <a href="https://github.com/m2m0ryc1oud131/url-drawer" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">GitHub 오픈소스 ↗</a>
      </div>
    </section>
    <section class="panel">
      <h2>최근 업데이트 내역</h2>
      <p class="small"><strong>v${esc(manifest.version)}</strong></p>
      <p class="small muted">• 12월 24~25일 자동 적용 후 26일 원래 테마로 복구되는 크리스마스 축제 테마와 설정 토글을 추가했습니다.<br>• 프로그램 정보 전용 탭과 좌우 균형 설정 레이아웃을 적용했습니다.<br>• Windows 탐색기 스타일 키보드 단축키(Ctrl+A, F2, Delete, ↑/↓, Ctrl+C, /)와 마우스 전용 버튼·더블 클릭·폴더 우클릭 메뉴를 추가했습니다.</p>
      <hr>
      <h3>키보드 · 마우스 단축키 안내</h3>
      <div class="shortcut-list">
        ${shortcuts.map(([label, keys]) => `<div class="shortcut-row"><span>${esc(label)}</span><span class="shortcut-kbd">${keys.map(k => `<kbd>${esc(k)}</kbd>`).join('')}</span></div>`).join('')}
      </div>
    </section>
  </div>`;
}
async function refreshJob() {
  if (state.startingJob) return;
  const request=++jobRequest;
  clearTimeout(jobTimer);
  const job = await rpc('job', { includePhase: true });
  if (request !== jobRequest || state.startingJob) return;
  state.job = job;
  renderJob();
  if (job?.status === 'running' && !document.hidden) jobTimer = setTimeout(() => refreshJob().catch(error => toast(error.message, true)), 1300);
}
function renderJob() {
  const box = $('#job-panel');
  const loading = Boolean(state.startingJob), job = loading ? null : state.job;
  if (!loading && (!job || state.dismissedJob === job.taskId)) { box.hidden = true; return; }
  const status = loading ? 'starting' : job.status;
  const done = status === 'done', running = status === 'running', resumable = ['paused', 'review'].includes(status);
  const processed = job?.cursor ?? 0, total = job?.tabs.length ?? state.startingJob;
  const failures = job?.failures ?? [];
  const percent = done ? 100 : total ? Math.floor(processed / total * 100) : 0;
  box.hidden = false;
  box.dataset.status = status;
  box.dataset.hasFailures = String(failures.length > 0);
  const setText = (id, text) => { const el = $(id); if (el.textContent !== text) el.textContent = text; };
  setText('#job-title', ({ starting: '탭 열기 준비 중…', running: '탭 여는 중…', paused: '탭 열기 일시 정지', review: '계속 열기 전에 확인이 필요해요', done: failures.length ? '일부 탭을 열지 못했어요' : '탭 열기 완료', cancelled: '탭 열기 종료' })[status]);
  setText('#job-count', loading ? `${total}개 탭` : total ? `${processed} / ${total}개 처리` : '열 새 탭 없음');
  setText('#job-percent', loading || !total ? '' : `${percent}%`);
  const progress = $('#job-progress');
  progress.max = Math.max(1, total);
  if (loading) progress.removeAttribute('value');
  else progress.value = done && !total ? 1 : processed;
  progress.setAttribute('aria-valuetext', loading ? '열기 준비 중' : `${processed}개 처리, 대상 ${total}개`);
  const batch = job?.opening?.tabBatch || 1;
  const waitingForPrevious = Boolean(running && batch === 1 && job?.opening?.waitForTabLoad !== false && (job.waitingForLoad || job.waitingTabId));
  setText('#job-phase', loading ? '열 순서와 대상 창을 확인하고 있어요.' : running
    ? waitingForPrevious ? '앞 탭이 로딩 중이에요. 끝나면 다음 탭을 열어요.' : batch > 1 ? `설정한 간격마다 ${batch}개씩 열고 있어요.` : '설정한 간격으로 탭을 하나씩 열고 있어요.'
    : resumable ? `남은 탭 ${total - processed}개 · 일시 정지했거나 확인이 필요합니다.` : '');
  setText('#job-results', loading ? '' : `열림 ${job.opened.length}개 · 건너뜀 ${job.skipped}개 · 실패 ${failures.length}개`);
  const controls = { pause: running, resume: resumable, cancel: running || resumable, retry: failures.length > 0 && (done || status === 'cancelled'), hide: done || status === 'cancelled' };
  for (const [action, visible] of Object.entries(controls)) {
    const button = $(`[data-action=job-${action}]`, box);
    button.hidden = !visible;
    if (job) button.dataset.taskId = job.taskId;
  }
  $('#job-pending').hidden = !(job?.pending && resumable);
  const details = $('#job-failures');
  details.hidden = !failures.length;
  const signature = failures.length ? `${job.taskId}:${failures.length}` : '';
  if (details.dataset.entries !== signature) {
    details.dataset.entries = signature;
    details.querySelector('ul').innerHTML = failures.slice(0, 50).map(row => `<li>${esc(row.url)} — ${esc(row.reason)}</li>`).join('');
  }
}
function selectedRows() { return [...state.selection].sort((a, b) => a - b).map(i => state.rows[i]).filter(Boolean); }
function selectedGroupIndices(){return groupTabIndices(state.editor?.tabs||[],state.groupQuery,state.groupScope).filter(i=>state.groupSelection.has(i));}
function selectedGroupTabs() { const r = editorData(); return selectedGroupIndices().map(i => r.tabs[i]); }
async function saveTabGroup(tabs, defaultName = '') {
  if (!tabs.length) throw new Error('저장할 탭을 선택하세요.');
  const title = prompt('탭 묶음 이름', defaultName || `작업 탭 · ${new Date().toLocaleString('ko-KR')}`); if (title === null) return;
  const windows = [...new Set(tabs.map(t => t.windowId))];
  const folderId = state.view === 'groups' ? state.folderId : '';
  const result = await rpc('save', { record: { type: 'group', title, folderId, tabs: tabs.map(t => ({ ...t, windowOrder: t.windowOrder ?? windows.indexOf(t.windowId) })), note: '' } });
  if(!await navigate('groups', folderId))return;editorEpoch++; state.editor = result.record; state.groupSelection = new Set(result.record.tabs.map((_, i) => i)); renderEditor(); toast('탭 묶음을 저장했습니다. 메모를 추가해보세요.');
}
async function assignGroupFolder(ids) {
  if (document.querySelector('#group-folder-dialog') || !ids.length) return;
  const view = viewEpoch;
  if (state.dirty && !await flushEditor()) return;
  const { folders } = await rpc('init');
  if (view !== viewEpoch || document.querySelector('#group-folder-dialog')) return;
  const items = ids.map(id => state.editor?.id === id ? state.editor : state.rows.find(row => row.id === id));
  if (items.some(item => !item || item.type !== 'group' || item.deletedAt)) throw new Error('이동할 묶음을 다시 선택하세요.');
  const dialog = document.createElement('dialog');
  dialog.id = 'group-folder-dialog';
  dialog.className = 'folder-dialog';
  dialog.setAttribute('aria-labelledby', 'group-folder-title');
  dialog.innerHTML = `<form method="dialog"><h2 id="group-folder-title">폴더로 이동</h2>
    <p class="small muted">${items.length === 1 ? esc(items[0].title) : `${items.length}개 탭 묶음`}</p>
    <label>대상 폴더<select id="group-folder-destination">${folderOptions(folders)}</select></label>
    <div class="toolbar group-folder-actions"><button type="button" data-group-folder-cancel>취소</button><button type="submit" class="primary" value="move">이동</button></div></form>`;
  const destination = dialog.querySelector('select');
  const submit = dialog.querySelector('[type=submit]');
  if (items.length === 1) destination.value = items[0].folderId || '';
  else {
    const placeholder = new Option('폴더 선택', '__choose');
    placeholder.disabled = true;
    destination.prepend(placeholder);
    destination.value = placeholder.value;
    submit.disabled = true;
    destination.onchange = () => { submit.disabled = destination.value === placeholder.value; };
  }
  dialog.querySelector('[data-group-folder-cancel]').onclick = () => dialog.close();
  document.body.append(dialog);
  const completed = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'move'), { once: true }));
  dialog.showModal();
  const confirmed = await completed, folderId = destination.value;
  dialog.remove();
  if (!confirmed) return;
  const result = await rpc('moveGroupsToFolder', { folderId, items: items.map(({ id, rev }) => ({ id, rev })) });
  if (!result.moved) return toast('선택한 묶음이 이미 해당 폴더에 있습니다.');
  await refreshInit();
  if (view === viewEpoch) await navigate('groups', folderId);
  toast(`${result.title}에 묶음 ${result.moved}개를 옮겼습니다.`);
}
async function mergeSelectedFolders() {
  if (selectedFolders.size < 2 || !await leaveEditor()) return;
  const folders = state.init.folders;
  const byId = new Map(folders.map(folder => [folder.id, folder]));
  const items = folders.filter(folder => selectedFolders.has(folder.id));
  const validTargets = new Set(folderMergeTargets(folders, selectedFolders).map(folder => folder.id));
  const pathLabel = folder => bookmarkFolderPath(byId, folder.id).map(item => item.title).join(' / ');
  const dialog = document.createElement('dialog');
  dialog.className = 'folder-dialog folder-merge-dialog';
  dialog.setAttribute('aria-labelledby', 'folder-merge-title');
  dialog.innerHTML = `<form method="dialog">
    <h2 id="folder-merge-title">선택한 폴더 합치기</h2>
    <p>선택한 폴더의 링크·탭 묶음·하위 폴더를 한 곳에 모읍니다. 같은 URL은 하나만 남기고 중복 링크는 휴지통으로 이동합니다. 합치기 전에 복구 스냅샷을 남기며, 그 뒤 수정이 없으면 되돌릴 수 있습니다.</p>
    <label>남길 폴더<select id="folder-merge-target">
      ${items.map(folder => `<option value="${esc(folder.id)}" ${validTargets.has(folder.id) ? '' : 'disabled'}>${esc(pathLabel(folder))}</option>`).join('')}
    </select></label>
    <div class="folder-merge-sources"><strong>합쳐지는 폴더</strong><ul></ul></div>
    <div class="toolbar group-folder-actions"><button type="submit" value="cancel" autofocus>취소</button>
      <button type="submit" value="merge" class="primary">폴더 합치기</button></div>
  </form>`;
  const destination = $('#folder-merge-target', dialog);
  destination.value = validTargets.has(state.folderId) ? state.folderId : [...validTargets][0];
  const updateSources = () => {
    $('.folder-merge-sources ul', dialog).replaceChildren(...items.filter(folder => folder.id !== destination.value).map(folder => {
      const li = document.createElement('li');
      li.textContent = pathLabel(folder);
      return li;
    }));
  };
  destination.onchange = updateSources;
  updateSources();
  document.body.append(dialog);
  const confirmed = await new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'merge'), { once: true });
    dialog.showModal();
  });
  dialog.remove();
  if (!confirmed) return;
  const result = await rpc('mergeFolders', {
    targetId: destination.value, items: items.map(({ id, updatedAt }) => ({ id, updatedAt })),
  });
  selectedFolders.clear();
  folderSelectionAnchor = null;
  await refreshInit();
  drawFolderSelection();
  await action('folder-view', { dataset: { id: result.id } });
  toast(`${result.title}에 ${result.folders}개 폴더를 합쳤어요. 중복 링크 ${result.duplicates}개를 휴지통으로 옮겼어요. 상단에서 되돌릴 수 있어요.`);
}
function clearCatalogGroups() {
  state.groupCatalogSelection.clear();
  state.groupCatalogAnchor = null;
}
function updateGroupCatalogSelection() {
  const count = state.groupCatalogSelection.size, master = $('#group-catalog-all');
  if (!master) return;
  master.checked = count > 0 && count === state.rows.length;
  master.indeterminate = count > 0 && count < state.rows.length;
  master.disabled = !state.rows.length;
  $('.group-batch').hidden = !count;
  $('.group-collection-hint').hidden = !!count;
  $('[data-action=group-catalog-none]').hidden = !count;
  $('[data-action=group-catalog-merge]').disabled = count < 2;
  $('#group-catalog-count').textContent = count ? `${count}개 선택` : '';
  document.querySelectorAll('[data-group-catalog-select]').forEach(input => {
    input.checked = state.groupCatalogSelection.has(input.dataset.groupCatalogSelect);
    input.closest('.group-collection-row').classList.toggle('group-checked', input.checked);
  });
}
async function quickGroupSave(){
  if(state.groupSaving)return;state.groupSaving=true;const view=viewEpoch,request=recordRequest;
  const folderId = state.folderId;
  const saveButtons = [...document.querySelectorAll('[data-action=group-save-current]')];
  saveButtons.forEach(button => { if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent; button.textContent = '저장 중…'; button.setAttribute('aria-busy', 'true'); });
  try{
    if(!await leaveEditor())return;
    const current=await rpc('tabs',{baseWindowId:state.baseWindowId});
    if(!current.rows.length)throw new Error('저장할 웹 탭이 없습니다. 웹 페이지를 연 뒤 다시 눌러주세요.');
    const title=`작업 · ${new Date().toLocaleString('ko-KR',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}`;
    const result=await rpc('save',{record:{type:'group',title,folderId,note:'',tabs:current.rows}});
    const savedCount = result.record.tabs.length;
    if(view!==viewEpoch||request!==recordRequest){await refreshInit();toast(`${savedCount}개 탭을 묶음에 저장했습니다.`);return;}
    if (state.view !== 'groups') { toast(`${savedCount}개 탭을 새 묶음에 저장했습니다.`); await navigate('groups'); return; }
    if(state.dirty&&!await flushEditor())return;
    if(view!==viewEpoch||request!==recordRequest)return;
    editorEpoch++;recordRequest++;state.q='';state.page=0;state.editor=result.record;state.dirty=false;state.groupQuery='';state.groupScope='';state.groupShown=50;state.groupUndo=null;state.groupSelection=new Set(result.record.tabs.map((_,i)=>i));
    await renderCatalog();await refreshInit();toast(`${savedCount}개 탭을 새 묶음에 저장했습니다.`);
  }finally{state.groupSaving=false;document.querySelectorAll('[data-action=group-save-current]').forEach(button=>{button.disabled=false;button.removeAttribute('aria-busy');if(button.dataset.idleLabel)button.textContent=button.dataset.idleLabel;});}
}
async function appendCurrentGroup(id){
  if(state.groupAppending)return;state.groupAppending=true;
  try{
    if(state.dirty&&!await flushEditor())return;
    const record=await rpc('get',{id:id||state.editor?.id});
    if(record.type!=='group'||record.deletedAt)throw new Error('추가할 묶음을 다시 선택해주세요.');
    const sequence=editSequence,current=await rpc('tabs',{baseWindowId:state.baseWindowId});
    if(!current.rows.length)throw new Error('추가할 웹 탭이 없습니다.');
    const preview=appendGroupTabs(record.tabs,current.rows,true);
    if(!preview.added){toast(`이미 모두 보관되어 있습니다. 중복 ${preview.skipped}개 제외.`);return;}
    if(!confirm(`“${record.title}”에 현재 창의 탭 ${preview.added}개를 추가할까요?\n중복 ${preview.skipped}개 제외 · 추가 후 ${preview.tabs.length}개`))return;
    const result=await rpc('appendGroup',{id:record.id,rev:record.rev,tabs:current.rows,dedupe:true});
    const editing=state.editor?.id===record.id && (state.dirty||document.activeElement?.closest('#editor-form,#group-tabs'));
    if(state.editor?.id===record.id){const oldLength=record.tabs.length,latest=editorData();state.editor=editSequence===sequence?result.record:{...result.record,title:latest.title,note:latest.note,tabs:result.record.tabs.map((tab,i)=>i<oldLength?{...tab,note:latest.tabs[i]?.note||''}:tab)};state.groupUndo=null;for(let i=oldLength;i<result.record.tabs.length;i++)state.groupSelection.add(i);}
    if(state.view==='groups'){
      if(editing){
        // Preserve live textareas and their caret while adding only new visible rows.
        const template=document.createElement('template');template.innerHTML=groupTabList(state.editor,state);
        const list=$('#group-tabs');for(const row of template.content.querySelectorAll('[data-group-row]'))if(Number(row.dataset.groupRow)>=record.tabs.length)list?.append(row);
        const caption=$('.group-list-count');if(caption)caption.textContent=template.content.querySelector('.group-list-count').textContent;
        const meta=$(`[data-record="${record.id}"] .record-sub`);if(meta)meta.textContent=`${result.record.tabs.length}개 탭 · 방금 저장`;
        const total=$('.group-detail-meta>span');if(total)total.textContent=`${result.record.tabs.length}개 탭`;
        const stats=$('#group-tools-summary');if(stats)stats.innerHTML=groupToolsSummary(state.editor.tabs);
        const openAll=$('[data-action=group-open-all]');if(openAll)openAll.textContent=`전체 ${state.editor.tabs.length}개 열기`;
        updateGroupSelection(state);updateGroupOrderControls();
      }else await renderCatalog();
    }await refreshInit();
    toast(result.added?`${result.added}개 탭을 이어서 추가했습니다. 중복 ${result.skipped}개 제외.`:`이미 모두 보관되어 있습니다. 중복 ${result.skipped}개 제외.`);
  }finally{state.groupAppending=false;}
}
function openGroupTabMenu(index,x,y,anchor){
  const record=state.editor,tab=record?.tabs?.[index];if(!tab)return;
  const epoch=editorEpoch,restricted=!!state.groupQuery||!!state.groupScope||!!record.deletedAt;
  const run=name=>()=>{if(epoch!==editorEpoch||state.editor?.id!==record.id)throw new Error('묶음을 다시 선택해주세요.');return action(name,{dataset:{index:String(index)}});};
  const button=anchor||$(`[data-group-row="${index}"] [data-action=group-tab-menu]`),rect=button?.getBoundingClientRect();
  mouseMenu.open([
    {label:'새 탭으로 열기',run:run('group-single-open')},
    {label:'URL 복사',run:()=>copyToClipboard(tab.url,'URL을 복사했습니다.')},
    {label:'맨 위로 이동',disabled:restricted||index===0,run:run('group-move-top')},
    {label:'위로 이동',disabled:restricted||index===0,run:run('group-move-up')},
    {label:'아래로 이동',disabled:restricted||index===record.tabs.length-1,run:run('group-move-down')},
    {label:'맨 아래로 이동',disabled:restricted||index===record.tabs.length-1,run:run('group-move-bottom')},
    {label:'이 탭만 삭제',danger:true,disabled:!!record.deletedAt,run:run('group-delete-one')}
  ],x??rect?.left??0,y??rect?.bottom??0,button);
}
let groupUndoSerial = 1;
function stampGroupTabs(tabs) {
  for (const tab of tabs || []) if (!tab._undo) tab._undo = groupUndoSerial++;
}
function tabsInIdOrder(tabs, ids) {
  if (!Array.isArray(ids) || ids.length !== tabs.length) return null;
  const byId = new Map();
  for (const tab of tabs) {
    if (!tab._undo || byId.has(tab._undo)) return null;
    byId.set(tab._undo, tab);
  }
  if (ids.some(id => !byId.has(id))) return null;
  return ids.map(id => byId.get(id));
}
function rememberGroupTabs() {
  const record = state.editor;
  if (!record || record.type !== 'group' || !record.tabs) return;
  if (state.groupHistoryId !== record.id) { state.groupPast = []; state.groupFuture = []; state.groupHistoryId = record.id; }
  stampGroupTabs(record.tabs);
  state.groupPast.push({ ids: record.tabs.map(tab => tab._undo), selection: [...state.groupSelection] });
  if (state.groupPast.length > 30) state.groupPast.shift();
  state.groupFuture = [];
}
async function applyGroupHistory(tabs, selection) {
  const record = editorData();
  if (!record || record.type !== 'group' || record.deletedAt) return;
  state.editor = { ...record, tabs };
  state.groupSelection = new Set((selection || []).filter(index => index < tabs.length));
  state.groupUndo = null;
  state.dirty = true;
  editSequence++;
  clearTimeout(saveTimer);
  renderGroupList();
  if ($('#save-status')) $('#save-status').textContent = '순서 저장 중…';
  await saveEditor(true);
}
async function stepGroupHistory(direction) {
  const source = direction === 'undo' ? state.groupPast : state.groupFuture;
  const target = direction === 'undo' ? state.groupFuture : state.groupPast;
  const record = state.editor;
  if (!source?.length || record?.type !== 'group' || !record.tabs || record.deletedAt) return false;
  stampGroupTabs(record.tabs);
  const entry = source.pop();
  const next = tabsInIdOrder(record.tabs, entry.ids);
  if (!next) { source.push(entry); return false; }
  target.push({ ids: record.tabs.map(tab => tab._undo), selection: [...state.groupSelection] });
  if (target.length > 30) target.shift();
  await applyGroupHistory(next, entry.selection);
  return true;
}
async function undoGroupHistory() {
  if (await stepGroupHistory('undo')) return;
  if (state.groupUndo) return changeGroupOrder(state.groupUndo, { undo: true });
  if (state.groupDeleteUndo) return undoGroupDeletion();
}
async function redoGroupHistory() {
  await stepGroupHistory('redo');
}
function applyGroupClick(index, event) {
  const visible = groupTabIndices(state.editor.tabs, state.groupQuery, state.groupScope);
  const result = selectIndices(visible, state.groupSelection, index, {
    additive: event.ctrlKey || event.metaKey,
    range: event.shiftKey,
    anchor: state.groupAnchor
  });
  state.groupSelection = result.selected;
  state.groupAnchor = result.anchor;
  updateGroupSelection(state);
}
function selectCatalogGroups(event, id) {
  const visible = state.rows.map(row => row.id);
  const additive = event.ctrlKey || event.metaKey;
  if (event.shiftKey) {
    const end = visible.indexOf(id), anchor = visible.indexOf(state.groupCatalogAnchor);
    if (!additive) state.groupCatalogSelection.clear();
    if (end >= 0) {
      const start = anchor < 0 ? end : anchor;
      for (const item of visible.slice(Math.min(start, end), Math.max(start, end) + 1)) state.groupCatalogSelection.add(item);
      if (anchor < 0) state.groupCatalogAnchor = id;
    }
  } else {
    if (!additive) state.groupCatalogSelection.clear();
    if (additive && state.groupCatalogSelection.has(id)) state.groupCatalogSelection.delete(id);
    else state.groupCatalogSelection.add(id);
    state.groupCatalogAnchor = id;
  }
  updateGroupCatalogSelection();
}
async function markOpenTabs() {
  if (state.editor?.type !== 'group') return;
  const id = state.editor.id, epoch = editorEpoch;
  const result = await rpc('tabs', { baseWindowId: state.baseWindowId, all: true });
  if (epoch !== editorEpoch || state.editor?.id !== id) return;
  state.openUrls = new Set(result.rows.map(row => row.url));
  document.querySelectorAll('[data-group-row]').forEach(row => {
    const tab = state.editor.tabs[Number(row.dataset.groupRow)];
    const flag = row.querySelector('.group-open-flag');
    if (flag) flag.hidden = !state.openUrls.has(tab?.url);
  });
}
function modeOptions(selected = 'exact', includeKeep = false) {
  const modes = includeKeep ? [['keep', '중복을 지우지 않음'], ...Object.entries(DUPLICATE_MODES)] : Object.entries(DUPLICATE_MODES);
  return modes.map(([value, label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
}
function askDialog(html) {
  if (document.querySelector('.group-add-dialog')) return Promise.resolve(null);
  const dialog = document.createElement('dialog');
  dialog.className = 'group-add-dialog';
  dialog.innerHTML = html;
  document.body.append(dialog);
  dialog.showModal();
  return new Promise(resolve => {
    let settled = false;
    const finish = value => { if (settled) return; settled = true; dialog.close(); dialog.remove(); resolve(value); };
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    dialog.querySelector('[data-dialog-cancel]')?.addEventListener('click', () => finish(null));
    dialog.querySelector('form')?.addEventListener('submit', event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.target));
      finish(data);
    });
  });
}
async function mergeSelectedGroups() {
  if (!await flushEditor()) return;
  const epoch = editorEpoch, sequence = editSequence;
  const ids = state.rows.filter(row => state.groupCatalogSelection.has(row.id)).map(row => row.id);
  if (ids.length < 2) throw new Error('이 목록에서 묶음을 2개 이상 선택하세요. 검색 중이면 지금 보이는 결과만 합칩니다.');
  const records = [];
  for (const id of ids) {
    const record = await rpc('get', { id });
    if (record.deletedAt || record.type !== 'group') throw new Error('합칠 수 없는 묶음이 있습니다. 목록을 새로고침하세요.');
    records.push(record);
  }
  const dialog = document.createElement('dialog');
  dialog.className = 'group-add-dialog';
  dialog.innerHTML = `<form><h2>선택한 묶음 합치기</h2><p class="small muted">남길 묶음 뒤에 목록 순서로 붙입니다. 저장된 주소의 ? 와 # 은 바꾸지 않습니다. 나머지 묶음은 휴지통으로 옮깁니다.</p><label>남길 묶음<select name="destination">${records.map(record => `<option value="${esc(record.id)}">${esc(record.title)} · ${record.tabs.length}개</option>`).join('')}</select></label><label>같은 주소<select name="mode">${modeOptions('keep', true)}</select></label><p id="merge-preview" class="small"></p><div class="toolbar"><button type="button" data-dialog-cancel>취소</button><button class="primary" type="submit">합치기</button></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  const paint = () => {
    const destination = dialog.querySelector('[name=destination]').value;
    const mode = dialog.querySelector('[name=mode]').value;
    const preview = mergeGroupTabs(records, destination, mode);
    const box = $('#merge-preview', dialog);
    const over = preview.tabs.length > LIMITS.urls;
    box.textContent = over ? `합치면 ${preview.tabs.length}개라 1,000개 상한을 넘습니다.` : `결과 ${preview.tabs.length}개 · 같은 기준으로 붙이지 않는 주소 ${preview.skipped}개`;
    dialog.querySelector('[type=submit]').disabled = over;
    return preview;
  };
  paint();
  dialog.querySelector('[name=destination]').addEventListener('change', paint);
  dialog.querySelector('[name=mode]').addEventListener('change', paint);
  const choice = await new Promise(resolve => {
    dialog.addEventListener('cancel', event => { event.preventDefault(); resolve(null); });
    dialog.querySelector('[data-dialog-cancel]').addEventListener('click', () => resolve(null));
    dialog.querySelector('form').addEventListener('submit', event => {
      event.preventDefault();
      resolve({ destination: dialog.querySelector('[name=destination]').value, mode: dialog.querySelector('[name=mode]').value });
    });
  });
  dialog.close();
  dialog.remove();
  if (!choice) return;
  if (epoch !== editorEpoch || sequence !== editSequence) throw new Error('편집 내용이 바뀌었습니다. 묶음을 다시 선택하세요.');
  const saved = await rpc('mergeGroups', { ...choice, items: records.map(({id, rev}) => ({id, rev})) });
  if (epoch !== editorEpoch || sequence !== editSequence) return;
  clearCatalogGroups();
  if (state.editor?.id === saved.record.id) { state.editor = saved.record; state.dirty = false; state.groupPast = []; state.groupFuture = []; state.groupSelection = new Set(saved.record.tabs.map((_, index) => index)); }
  else if (ids.includes(state.editor?.id)) { editorEpoch++; state.editor = null; }
  await renderCatalog();
  toast(`묶음을 합쳤습니다. 탭 ${saved.record.tabs.length}개 · 같은 기준의 중복 ${saved.skipped}개는 뒤에 붙이지 않았습니다.`);
}
async function transferSelectedTabs() {
  if (!await flushEditor()) return;
  const source = state.editor;
  const epoch = editorEpoch, sequence = editSequence;
  const indices = selectedGroupIndices();
  const tabs = selectedGroupTabs();
  if (!tabs.length) throw new Error('옮길 탭을 검색 결과 안에서 선택하세요.');
  const choices = [];
  let page = 0, count = Infinity;
  while (choices.length < count && page < 40) {
    const data = await rpc('list', { view: 'groups', page, q: '' });
    count = data.count;
    choices.push(...data.rows.filter(row => row.id !== source.id));
    page++;
    if (!data.rows.length) break;
  }
  if (!choices.length) throw new Error('옮길 다른 묶음이 없습니다.');
  const choice = await askDialog(`<form><h2>선택한 URL ${tabs.length}개</h2><p class="small muted">검색 결과 안에서 고른 탭만 다룹니다. 저장되는 주소는 그대로입니다.</p><label>대상 묶음<select name="id">${choices.map(row => `<option value="${esc(row.id)}">${esc(row.title)} · ${row.tabCount}개</option>`).join('')}</select></label><label>방법<select name="how"><option value="copy">복사</option><option value="move">이동</option></select></label><label>같은 주소<select name="mode">${modeOptions('exact', true)}</select></label><div class="toolbar"><button type="button" data-dialog-cancel>취소</button><button class="primary" type="submit">적용</button></div></form>`);
  if (!choice) return;
  const destination = await rpc('get', { id: choice.id });
  if (epoch !== editorEpoch || sequence !== editSequence || state.editor?.rev !== source.rev) throw new Error('편집 내용이 바뀌었습니다. 탭을 다시 선택하세요.');
  if (destination.deletedAt || destination.type !== 'group') throw new Error('대상 묶음을 다시 선택하세요.');
  if (choice.how === 'move') {
    return deleteGroupItems(undefined, { confirmed: true, indices, moveTo: { id: destination.id, rev: destination.rev, mode: choice.mode } });
  }
  const filtered = filterNewTabs(destination.tabs, tabs, choice.mode);
  if (!filtered.tabs.length) { toast('대상 묶음에 같은 기준의 주소가 이미 있습니다.'); return; }
  const appended = await rpc('appendGroup', { id: destination.id, rev: destination.rev, tabs: filtered.tabs, dedupe: false });
  toast(`${appended.added}개를 복사했습니다. 같은 기준 ${filtered.skipped}개는 건너뛰었습니다.`);
}
async function previewDuplicateTabs() {
  const record = editorData();
  if (!record || record.type !== 'group') return;
  const visible = groupTabIndices(record.tabs, state.groupQuery, state.groupScope);
  const dialog = document.createElement('dialog');
  dialog.className = 'group-add-dialog';
  dialog.innerHTML = `<form><h2>중복 URL</h2><p class="small muted">비교에만 쓰입니다. 저장된 주소의 ? 와 # 은 지우지 않습니다.${state.groupQuery || state.groupScope ? ' 지금 검색·필터 결과만 살펴봅니다.' : ''}</p><label>판단 기준<select name="mode">${modeOptions('exact')}</select></label><div id="duplicate-preview"></div><div class="toolbar"><button type="button" data-dialog-cancel>닫기</button><button class="danger" type="submit" id="duplicate-remove" disabled>나중 항목만 삭제</button></div></form>`;
  document.body.append(dialog);
  dialog.showModal();
  const paint = () => {
    const mode = dialog.querySelector('[name=mode]').value;
    const plan = duplicatePlan(record.tabs, mode, visible);
    const box = $('#duplicate-preview', dialog);
    box.innerHTML = plan.groups.length ? `<ol class="group-duplicate-list">${plan.groups.slice(0, 30).map(group => `<li>${group.indices.map((index, order) => `<div>${order ? '삭제 예정 · ' : '유지 · '}${esc(record.tabs[index].url)}</div>`).join('')}</li>`).join('')}</ol>${plan.groups.length > 30 ? `<p class="small muted">외 ${plan.groups.length - 30}묶음</p>` : ''}<p class="small">삭제 ${plan.remove.length}개 · 주소는 위 글자 그대로입니다.</p>` : '<p>이 기준으로는 중복이 없습니다.</p>';
    $('#duplicate-remove', dialog).disabled = !plan.remove.length;
    return plan;
  };
  paint();
  dialog.querySelector('[name=mode]').addEventListener('change', paint);
  const closed = new Promise(resolve => {
    dialog.addEventListener('cancel', event => { event.preventDefault(); resolve(null); });
    dialog.querySelector('[data-dialog-cancel]').addEventListener('click', () => resolve(null));
    dialog.querySelector('form').addEventListener('submit', event => { event.preventDefault(); resolve(dialog.querySelector('[name=mode]').value); });
  });
  const mode = await closed;
  dialog.close();
  dialog.remove();
  if (!mode) return;
  const plan = duplicatePlan(editorData().tabs, mode, groupTabIndices(editorData().tabs, state.groupQuery, state.groupScope));
  if (!plan.remove.length) return;
  await deleteGroupItems(undefined, { indices: plan.remove, confirmed: true });
}
async function deleteGroupItems(singleIndex, options = {}){
  if(state.groupDeleting)return;
  if(state.dirty&&!await flushEditor())return;
  const record=editorData();if(record?.type!=='group'||record.deletedAt)throw new Error('삭제할 탭 묶음을 선택해주세요.');
  const indices=options.indices || (singleIndex===undefined?selectedGroupIndices():[singleIndex]);
  if(!indices.length)throw new Error('검색 결과에서 삭제할 탭을 선택하세요.');
  const query=state.groupQuery||'',remaining=record.tabs.length-indices.length;
  if (!options.confirmed && indices.length > 1 && !await confirmRemoval({
    title: `선택한 탭 ${indices.length}개를 휴지통으로 이동`,
    description: remaining ? `묶음에 탭 ${remaining}개가 남습니다. 옮긴 탭은 휴지통에서 복원할 수 있습니다.` : '선택한 탭이 이 묶음의 전체입니다. 휴지통에서 묶음을 복원할 수 있습니다.',
    items: indices.map(i => record.tabs[i].title)
  })) return;
  state.groupDeleting=true;const target=$('#editor'),epoch=editorEpoch,view=viewEpoch;if(target)target.inert=true;
  try{
    const result=await rpc('removeGroupTabs',{id:record.id,rev:record.rev,indices,query,scope:state.groupScope,moveTo:options.moveTo});state.groupDeleteUndo=result.undo;
    if(epoch===editorEpoch&&state.editor?.id===record.id){
      const removed=new Set(result.positions),oldSelection=state.groupSelection;let next=0;const selection=new Set();record.tabs.forEach((_,i)=>{if(!removed.has(i)){if(oldSelection.has(i))selection.add(next);next++;}});
      state.groupSelection=selection;state.groupUndo=null;state.groupPast=[];state.groupFuture=[];state.dirty=false;
      if(result.record.deletedAt){editorEpoch++;state.editor=null;state.groupSelection.clear();}else state.editor=result.record;
    }
    if(view===viewEpoch)await renderCatalog();await refreshInit();
    toast(options.moveTo ? `${result.removed}개 이동 · 중복 ${indices.length-result.removed}개는 원본에 남겼습니다.` : `탭 ${result.removed}개를 휴지통으로 옮겼습니다.`);
  }finally{state.groupDeleting=false;if(target)target.inert=false;}
}
async function undoGroupDeletion(){
  const undo=state.groupDeleteUndo;if(state.groupDeleting||!undo||!await leaveEditor())return;
  const view=viewEpoch,request=recordRequest,target=$('#editor');state.groupDeleting=true;if(target)target.inert=true;
  try{
    const result=await rpc('restoreGroupTabs',{id:undo.id});state.groupDeleteUndo=null;
    if(view===viewEpoch&&request===recordRequest&&state.view==='groups'){editorEpoch++;recordRequest++;state.q='';state.page=0;state.editor=result.record;state.dirty=false;state.groupQuery='';state.groupScope='';state.groupUndo=null;state.groupShown=50;state.groupSelection=new Set(result.record.tabs.map((_,i)=>i));await renderCatalog();}
    await refreshInit();toast(`${result.restored}개 탭을 원래 묶음에 복구했습니다.`);
  }finally{state.groupDeleting=false;if(target)target.inert=false;}
}
async function trashSavedRecord(id) {
  if (state.editor?.id === id && state.dirty && !await flushEditor()) return;
  const view = viewEpoch, record = state.editor?.id === id ? state.editor : await rpc('get', { id });
  if (record.deletedAt) throw new Error('이미 휴지통에 있는 항목입니다.');
  const group = record.type === 'group';
  if (!await confirmRemoval({
    title: group ? '묶음을 휴지통으로 이동' : '링크를 휴지통으로 이동',
    description: group ? `묶음 전체와 탭 ${record.tabs.length}개가 이동합니다. 휴지통에서 복원할 수 있습니다.` : '휴지통에서 링크와 메모를 복원할 수 있습니다.',
    items: [record.title]
  })) return;
  await rpc('change', { id, rev: record.rev, action: 'delete' });
  if (state.editor?.id === id) { editorEpoch++; state.editor = null; state.dirty = false; }
  if (view === viewEpoch) await renderCatalog();
  await refreshInit();
  toast('휴지통으로 옮겼습니다.');
}
async function action(name, button) {
  const id = button?.dataset.id, index = Number(button?.dataset.index);
  if(name.startsWith('job-') && button?.dataset.taskId!==state.job?.taskId)throw new Error('탭 열기 작업이 변경되었습니다. 현재 상태를 다시 확인해주세요.');
  switch (name) {
    case 'group-handle-menu': case 'group-tab-menu': return openGroupTabMenu(index,undefined,undefined,button);
    case 'group-delete-one': return deleteGroupItems(index);
    case 'group-delete-selected': return deleteGroupItems();
    case 'group-delete-undo': return undoGroupDeletion();
    case 'group-delete-undo-dismiss': state.groupDeleteUndo=null;return renderCatalog();
    case 'group-delete-entire': return trashSavedRecord(state.editor.id);
    case 'group-save-current': return quickGroupSave();
    case 'group-quick-open': {const record=await rpc('get',{id});if(record.deletedAt)throw new Error('휴지통으로 이동한 묶음입니다.');return beginOpen(record.tabs,{skipExisting:!!state.groupSkip});}
    case 'group-append-current': return appendCurrentGroup(id);
    case 'group-folder': return assignGroupFolder([id || state.editor?.id].filter(Boolean));
    case 'group-catalog-folder': return assignGroupFolder([...state.groupCatalogSelection]);
    case 'group-catalog-none': clearCatalogGroups();return updateGroupCatalogSelection();
    case 'group-catalog-open': {
      const ids=state.rows.filter(row=>state.groupCatalogSelection.has(row.id)).map(row=>row.id);if(!ids.length)throw new Error('불러올 묶음을 선택하세요.');
      const records=await Promise.all(ids.map(id=>rpc('get',{id})));if(records.some(record=>record.deletedAt||record.type!=='group'))throw new Error('선택한 묶음이 변경되었습니다. 목록을 새로고침해주세요.');
      const tabs=records.flatMap(record=>record.tabs);if(tabs.length>LIMITS.urls)throw new Error('선택한 탭이 1,000개를 넘습니다. 묶음을 나누어 불러오세요.');return beginOpen(tabs,{skipExisting:!!state.groupSkip});
    }
    case 'group-catalog-merge': return mergeSelectedGroups();
    case 'group-tools-toggle': return toggleGroupTools();
    case 'group-collection-menu': return openSavedGroupMenu(button);
    case 'go-bulk': return navigate('bulk');
    case 'go-archive-folder': return state.view === 'archive' && $('#library-tools', content)
      ? showArchiveFolder() : navigate('archive', '', { archiveFolder: true });
    case 'go-recovery': return navigate('recovery');
    case 'retry-backup': return fullDiskBackup(refreshInit,true);
    case 'go-settings': return navigate('settings');
    case 'go-trash': return navigate('trash');
    case 'go-bookmarks': {
      if (state.view === 'saved-bookmarks') state.bookmarkFolder = state.folderId;
      return navigate('bookmarks');
    }
    case 'bookmark-library': return navigate('saved-bookmarks');
    case 'bookmark-import-location': {
      const folderId = state.bookmarkImport?.destinationId;
      return navigate('saved-bookmarks', state.init.folders.some(folder => folder.id === folderId) ? folderId : '');
    }
    case 'bookmark-folder-view': return navigate('saved-bookmarks', id || '');
    case 'bookmark-folder-add': case 'bookmark-folder-rename': {
      const folder = name === 'bookmark-folder-rename' ? state.init.folders.find(item => item.id === id) : null;
      if (name === 'bookmark-folder-rename' && !folder) return;
      const parentId = state.folderId;
      const saved = await editTitleDialog({
        heading: folder ? '폴더 이름 변경' : parentId ? '하위 폴더 만들기' : '북마크 폴더 만들기',
        label: '폴더 이름', title: folder?.title,
        commit: ({title}) => rpc('folder', folder ? { id: folder.id, updatedAt: folder.updatedAt, title } : { parentId, bookmarkFolder: true, title })
      });
      if (!saved) return;
      await refreshInit();
      if (state.view !== 'saved-bookmarks') return;
      if (folder && state.folderId === folder.id) return navigate('saved-bookmarks', folder.id);
      return renderCatalog();
    }
    case 'save-all-folder': {
      const saved=await saveAllTabsFolder({folders:state.init.folders,baseWindowId:state.baseWindowId});if(!saved)return;
      await refreshInit();await navigate('inbox',saved.folder.id);toast(`${saved.added}개 탭을 ${saved.folder.title} 폴더에 보관했습니다. 제외 ${saved.excluded}개`);return;
    }
    case 'folder-open': return beginOpen(await rpc('folderTabs',{id:state.folderId}),{restore:true,skipExisting:true});
    case 'catalog-kind': return navigate(button.dataset.kind,state.folderId);
    case 'catalog-select-all': state.catalogSelection = new Set(pageCatalogRows().map(r => r.id)); return updateCatalogSelection();
    case 'catalog-open': {
      const links = selectedCatalogLinks();
      if (links.length) return beginOpen(links);
      return;
    }
    case 'catalog-copy': {
      const links = selectedCatalogLinks();
      if (links.length) return copyToClipboard(copyText(links), `${links.length}개 URL 복사 완료`);
      return;
    }
    case 'row-open': {
      const record = catalogLinks().find(r => r.id === id);
      if (record) return beginOpen([record]);
      return;
    }
    case 'row-menu': {
      const record = catalogLinks().find(r => r.id === id);
      if (!record) return;
      const rect = button.getBoundingClientRect();
      return openRecordMenu(record, rect.right - 180, rect.bottom + 4, button);
    }
    case 'go-about': return navigate('about');
    case 'catalog-trash': {
      const items = selectedCatalogLinks().map(r => ({ id: r.id, rev: r.rev }));
      if (!items.length) return;
      const result = await rpc('trashMany', { items });
      state.catalogSelection.clear();
      toast(`${result.count}개를 휴지통으로 옮겼습니다. 상단에서 되돌릴 수 있습니다.`);
      await renderCatalog(); return refreshInit();
    }
    case 'catalog-restore': {
      const items = state.rows.filter(r => state.catalogSelection.has(r.id)).map(r => ({ id: r.id, rev: r.rev }));
      if (!items.length) return;
      const result = await rpc('restoreMany', { items });
      state.catalogSelection.clear();
      toast(`${result.count}개를 휴지통에서 복원했습니다.`);
      await renderCatalog(); return refreshInit();
    }
    case 'undo-protect': {
      const result = await rpc('undoProtect');
      toast(`${result.count}개 항목을 되돌렸습니다.`);
      if (isCatalog()) await renderCatalog();
      return refreshInit();
    }
    case 'catalog-select-none': state.catalogSelection.clear(); return updateCatalogSelection();
    case 'catalog-favorites': return setCatalogFavorites(selectedCatalogLinks().map(r => r.id),true);
    case 'catalog-regular': return setCatalogFavorites(selectedCatalogLinks().map(r => r.id),false);
    case 'row-favorite': { const record = state.rows.find(r => r.id === id); if (record) return setCatalogFavorites([id],!record.favorite); return; }
    case 'editor-offline': {
      const r = editorData();
      if (state.dirty) await flushEditor();
      const tabs = await rpc('tabs', { baseWindowId: state.baseWindowId, all: true });
      const target = tabs.rows.find(t => t.url === r.url);
      if (!target) { toast('해당 페이지를 먼저 열어주세요. 열린 페이지를 분석해 파일로 저장합니다.'); return beginOpen([r]); }
      return navigate('offline', '', { tabId: target.id });
    }
    case 'copy-window': return copyTabs();
    case 'copy-all-windows': return copyTabs(true);
    case 'checkpoint': return checkpoint();
    case 'bulk-clear': $('#url-input').value = ''; return parseBulk();
    case 'bulk-open': { const p = parseBulk(); if (p?.valid.length) return beginOpen(p.valid, { target: $('#open-target').value, skipExisting: $('#skip-existing').checked }); return; }
    case 'bulk-save': { const p = parseBulk(); if (p?.valid.length) return saveTabGroup(p.valid); return; }
    case 'editor-reload': return reloadEditor();
    case 'new-link': {const request=++recordRequest;if(!await leaveEditor()||request!==recordRequest)return;if (!isCatalog() && !await navigate('inbox'))return;editorEpoch++;recordRequest++;clearTimeout(saveTimer); state.editor = { type: 'link', title: '', url: '', note: '', tags: [], folderId: state.folderId, favorite:state.view === 'favorites' }; state.dirty = false; renderEditor(); return $('#editor input').focus();}
    case 'close-editor': {const request=++recordRequest;if(!await leaveEditor()||request!==recordRequest)return;editorEpoch++;recordRequest++; state.editor = null; state.dirty = false; clearTimeout(saveTimer); return renderEditor();}
    case 'refresh-list': return renderCatalog();
    case 'merge-folders': return mergeSelectedFolders();
    case 'clear-folder-selection':
      selectedFolders.clear();
      folderSelectionAnchor = null;
      return drawFolderSelection();
    case 'page-prev': state.page = Math.max(0, state.page - 1); return renderCatalog();
    case 'page-next': state.page++; return renderCatalog();
    case 'folder-toggle': {
      const id = button.dataset.id;
      if (folderExpanded.has(id)) folderExpanded.delete(id); else folderExpanded.add(id);
      folderRows = visibleFolderRows(state.init.folders, folderExpanded);
      paintFolderWindow();
      return;
    }
    case 'folder-view': {
      const folder = state.init.folders.find(item => item.id === id);
      if (['groups', 'saved-bookmarks'].includes(state.view)) return navigate(state.view, id);
      if (folder?.bookmarkImported || folder?.bookmarkFolder) return navigate('saved-bookmarks', id);
      return navigate(state.view === 'favorites' ? 'favorites' : 'inbox', id);
    }
    case 'folder-remove': {
      if (state.dirty && !await flushEditor()) return;
      const folder = state.init.folders.find(folder => folder.id === id);
      if (!folder || !await confirmRemoval({
        title: '폴더 제거', description: '이 폴더의 링크와 탭 묶음은 미분류로 이동합니다. 하위 폴더는 한 단계 위로 이동합니다.',
        items: [folder.title], actionLabel: '폴더 제거'
      })) return;
      await rpc('folder', { id, remove: true, updatedAt: folder.updatedAt });
      await refreshInit();
      if (state.folderId === id) return navigate(state.view, state.view === 'saved-bookmarks' ? folder.parentId || '' : '');
      if (state.editor?.id && state.editor.folderId === id) state.editor = await rpc('get', { id: state.editor.id });
      if (isCatalog()) return renderCatalog();
      return;
    }
    case 'empty-trash': {
      const records=(await rpc('export')).records.filter(record=>record.deletedAt&&['link','group'].includes(record.type));if(!records.length)return toast('휴지통이 비어 있습니다.');
      if(await confirmDeletion({title:'휴지통 영구 삭제',description:`검토한 휴지통 ${records.length}개 항목을 영구 삭제합니다. 영구 삭제는 되돌릴 수 없습니다. 되돌리려면 비우기 전에 복원하세요.`,items:records.map(record=>record.title)})){await rpc('emptyTrash',{items:records.map(record=>({id:record.id,rev:record.rev}))});state.editor=null;await renderCatalog();return refreshInit();}return;
    }
    case 'editor-favorite': return setCatalogFavorites([state.editor.id],!state.editor.favorite);
    case 'editor-delete': return trashSavedRecord(state.editor.id);
    case 'editor-archive': case 'editor-restore': case 'editor-purge': {
      if (state.dirty) await flushEditor();
      const record=state.editor;
      if (name === 'editor-purge' && !await confirmDeletion({title:'항목 영구 삭제',description:'휴지통에서 이 항목을 영구 삭제합니다.',items:[record.title]})) return;
      const epoch=editorEpoch,view=viewEpoch;
      await rpc('change', { id: record.id, rev: record.rev, action: name.replace('editor-', '') });
      if(epoch===editorEpoch){editorEpoch++;state.editor=null;state.dirty=false;}
      if(view===viewEpoch)await renderCatalog();return refreshInit();
    }
    case 'editor-open': return state.editor.type === 'group'
      ? beginOpen(selectedGroupTabs(), { target: state.groupTarget, skipExisting: state.groupSkip })
      : beginOpen([editorData()]);
    case 'group-new': {
      if(state.dirty)await flushEditor();
      const folderId = state.folderId;
      const result=await chooseGroupAddition({title:'새 탭 묶음',tabs:[]},state.baseWindowId,{create:true,commit:addition=>rpc('save',{record:{type:'group',title:addition.title,folderId,tabs:addition.tabs,note:''}})});if(!result)return;
      editorEpoch++;recordRequest++;state.q='';state.page=0;state.editor=result.record;state.dirty=false;state.groupQuery='';state.groupScope='';state.groupShown=50;state.groupUndo=null;state.groupSelection=new Set(result.record.tabs.map((_,i)=>i));
      await renderCatalog();await refreshInit();toast(`${result.record.tabs.length}개 URL을 새 묶음에 저장했습니다.`);return;
    }
    case 'group-selection-top':
    case 'group-selection-bottom': {
      const moving=selectedGroupIndices();
      if(!moving.length)return;
      const slot=name==='group-selection-top'?0:state.editor.tabs.length;
      return changeGroupOrder(moveSelection(state.editor.tabs.length,moving,slot),{focusIndex:slot===0?0:state.editor.tabs.length-1,focusAction:'group-single-open'});
    }
    case 'group-move-top': return changeGroupOrder(moveTabOrder(state.editor.tabs.length,index,0),{focusIndex:0,focusAction:'group-single-open'});
    case 'group-move-bottom': return changeGroupOrder(moveTabOrder(state.editor.tabs.length,index,state.editor.tabs.length-1),{focusIndex:state.editor.tabs.length-1,focusAction:'group-single-open'});
    case 'group-move-up': return changeGroupOrder(moveTabOrder(state.editor.tabs.length,index,index-1),{focusIndex:index-1,focusAction:name});
    case 'group-move-down': return changeGroupOrder(moveTabOrder(state.editor.tabs.length,index,index+1),{focusIndex:index+1,focusAction:name});
    case 'group-sort': return changeGroupOrder(groupOrder(editorData().tabs,$('#group-sort-mode').value));
    case 'group-order-undo': return undoGroupHistory();
    case 'group-open-window': return beginOpen(selectedGroupTabs(), { target: 'new', skipExisting: state.groupSkip });
    case 'group-transfer': return transferSelectedTabs();
    case 'group-duplicates': return previewDuplicateTabs();
    case 'group-open-all': return beginOpen(editorData().tabs, { target: state.groupTarget, skipExisting: state.groupSkip });
    case 'group-single-open': return beginOpen([editorData().tabs[index]], { target: state.groupTarget });
    case 'group-append': {
      if(state.dirty)await flushEditor();
      const record=id?await rpc('get',{id}):state.editor, result=await chooseGroupAddition(record,state.baseWindowId,{commit:addition=>rpc('appendGroup',{id:record.id,rev:record.rev,...addition})});
      if(!result)return;
      if(state.editor?.id===record.id){state.editor=result.record;state.dirty=false;state.groupUndo=null;for(let i=record.tabs.length;i<result.record.tabs.length;i++)state.groupSelection.add(i);}
      await renderCatalog();await refreshInit();toast(`${result.added}개 탭 추가 · 중복 ${result.skipped}개 제외 · 총 ${result.record.tabs.length}개`);return;
    }
    case 'group-select-all': state.groupSelection = new Set(groupTabIndices(state.editor.tabs,state.groupQuery,state.groupScope)); return updateGroupSelection(state);
    case 'group-select-none': state.groupSelection.clear(); return updateGroupSelection(state);
    case 'group-more': state.groupShown = (state.groupShown || 50) + 50; return renderGroupList();
    case 'group-scope': state.groupScope = button.dataset.scope === 'local' || button.dataset.scope === 'web' ? button.dataset.scope : ''; state.groupShown = 50; return renderGroupList();
    case 'group-copy': return copyToClipboard(copyText(selectedGroupTabs()), `${state.groupSelection.size}개 URL 복사 완료`);
    case 'group-copy-all': return copyToClipboard(copyText(editorData().tabs), `${editorData().tabs.length}개 URL 복사 완료`);
    case 'group-to-links': { const r = await rpc('importLinks', { links: selectedGroupTabs().map(t => ({ ...t, source: '탭 묶음' })) }); toast(`${r.added}개 링크 저장 · 중복 ${r.skipped}개 제외`); return refreshInit(); }
    case 'refresh-tabs': return renderTabs(true);
    case 'copy-tab-range': return copyTabs(state.tabAll);
    case 'copy-selection': return copyToClipboard(copyText(selectedRows()), `${state.selection.size}개 URL 복사 완료`);
    case 'save-tabs': return saveTabGroup(selectedRows());
    case 'single-open': return beginOpen([state.rows[index]]);
    case 'select-all': state.selection = new Set(state.rows.map((_, i) => i)); document.querySelectorAll('[data-select-index]').forEach(c => { c.checked = true; }); return updateSelectionCount();
    case 'select-none': state.selection.clear(); document.querySelectorAll('[data-select-index]').forEach(c => { c.checked = false; }); return updateSelectionCount();
    case 'tab-prev': state.page = Math.max(0, state.page - 1); return state.view === 'tabs' ? renderTabs(true) : renderBookmarkRows();
    case 'tab-next': state.page++; return state.view === 'tabs' ? renderTabs(true) : renderBookmarkRows();
    case 'recovery-open': { const r = await rpc('get', { id }); return beginOpen(r.tabs, { restore: true, skipExisting: true, sourceId: id }); }
    case 'recovery-save': { const r = await rpc('get', { id }); return saveTabGroup(r.tabs, r.title); }
    case 'recovery-export': download(await rpc('export', { recoveryId: id }), fileName('url-drawer-recovery')); return toast('복구 파일 저장을 요청했습니다. 브라우저 다운로드 상태를 확인하세요.');
    case 'recovery-delete': {const record=await rpc('get',{id});if(await confirmDeletion({title:'복구본 삭제',description:'이 저장본의 복구 정보를 영구 삭제합니다. 필요한 탭은 먼저 JSON으로 백업하세요.',items:[`${record.title} · ${record.tabs.length}개 탭`]})){await rpc('removeRecovery',{id,updatedAt:record.updatedAt});await renderRecovery();return refreshInit();}return;}
    case 'dismiss-offer': await rpc('dismissOffer'); await refreshInit(); return toast('안내를 닫았습니다. 저장본은 계속 유지됩니다.');
    case 'allow-sessions': if (await chrome.permissions.request({ permissions: ['sessions'] })) return renderSessions(); return toast('권한을 허용하지 않았습니다. 다른 기능은 계속 사용할 수 있어요.');
    case 'refresh-sessions': return renderSessions();
    case 'session-open': return beginOpen(state.sessions[index].tabs);
    case 'session-save': { const r = state.sessions[index]; if (r.tabs.length > 1) return saveTabGroup(r.tabs, r.title); if(!await navigate('inbox'))return;editorEpoch++; state.editor = { ...r.tabs[0], type: 'link', source: '최근 닫은 탭', note: '', tags: [] }; renderEditor(); return; }
    case 'bookmark-source': {
      if (bookmarkImportRunning() || state.bookmarkMode === button.dataset.mode) return;
      state.bookmarkMode = button.dataset.mode;
      state.bookmarks = null;
      resetBookmarkSelection();
      await renderView();
      if (state.view === 'bookmarks') $(`[data-action=bookmark-source][data-mode=${state.bookmarkMode}]`)?.focus();
      return;
    }
    case 'bookmark-pick-file': return $('#bookmark-file').click();
    case 'allow-bookmarks': {
      if (!await chrome.permissions.request({ permissions: ['bookmarks'] })) return toast('북마크 권한을 허용하지 않았습니다.');
      if (state.view === 'bookmarks' && state.bookmarkMode === 'current') return renderView();
      return;
    }
    case 'bookmark-import': return importSelectedBookmarks();
    case 'export': download(JSON.stringify(await rpc('export')), fileName('url-drawer-backup')); return toast('백업 파일 저장을 요청했습니다. 브라우저 다운로드 상태를 확인하세요.');
    case 'support-export': download(await rpc('diagnostics'),fileName('url-drawer-diagnostics')); return toast('URL·메모를 제외한 지원용 정보를 저장했습니다.');
    case 'export-txt': { const data = await rpc('export'); const rows = data.records.filter(r => r.type === 'link' && !r.deletedAt); download(copyText(rows), fileName('url-drawer-urls').replace('.json', '.txt'), 'text/plain'); return; }
    case 'import-apply': if (!state.importRaw) return; if (!confirm('검토한 파일을 기존 자료에 병합할까요? 기존 항목은 덮어쓰지 않습니다.')) return; { const r = await rpc('import', { raw: state.importRaw, apply: true }); state.importRaw = null; $('#import-preview').textContent = `완료 · 추가 ${r.added}개 · 건너뜀 ${r.skipped}개`; $('#import-apply').disabled = true; toast('백업을 병합했습니다.'); return refreshInit(); }
    case 'job-pause': await rpc('controlJob', { command: 'pause',taskId:button.dataset.taskId }); return refreshJob();
    case 'job-cancel': await rpc('controlJob', { command: 'cancel',taskId:button.dataset.taskId }); return refreshJob();
    case 'job-resume': { const taskId=button.dataset.taskId,pending = state.job.pending ? (confirm('중단 직전 주소가 이미 열려 있나요?\n확인: 이미 열렸으므로 건너뛰기\n취소: 아직 안 열렸으므로 재시도') ? 'skip' : 'retry') : null; await rpc('controlJob', { command: 'resume', pending,taskId }); return refreshJob(); }
    case 'job-hide': state.dismissedJob = state.job.taskId; return refreshJob();
    case 'job-retry': return beginOpen(state.job.failures);
  }
}
async function handleClick(event) {
  if(event.target.closest('a[data-url-link]') && (event.detail===0||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey))return;
  const card = event.target.closest('[data-group-row]');
  if (card && state.editor?.type === 'group' && !event.target.closest('a,button,textarea,summary')) {
    const modified = event.ctrlKey || event.metaKey || event.shiftKey;
    if (modified && event.target.matches('input[type=checkbox]')) event.preventDefault();
    if (modified || !event.target.closest('input,label')) {
      applyGroupClick(Number(card.dataset.groupRow), event);
      return;
    }
  }
  const groupBox = event.target.closest('[data-group-catalog-select]');
  if (groupBox) {
    // Native checkbox activation has already toggled checked at click time.
    if (event.shiftKey) return selectCatalogGroups(event, groupBox.dataset.groupCatalogSelect);
    const id = groupBox.dataset.groupCatalogSelect;
    if (groupBox.checked) state.groupCatalogSelection.add(id);
    else state.groupCatalogSelection.delete(id);
    state.groupCatalogAnchor = id;
    return updateGroupCatalogSelection();
  }
  if (event.target.closest('[data-catalog-select],#group-catalog-all')) return;
  const view = event.target.closest('button[data-view]');
  if (view) {
    if (view.dataset.view === 'groups' && state.view === 'groups' && !state.folderId &&
        !state.q && !state.page && content.querySelector('.group-workspace')) return;
    return navigate(view.dataset.view);
  }
  const button = event.target.closest('[data-action]');
  if (button && !button.disabled) {
    if (button.dataset.action === 'folder-view') {
      event.preventDefault();
      selectFolder(event, button);
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    }
    if (button.hasAttribute('popovertarget')) {
      event.preventDefault();
      return toggleGroupTools();
    }
    button.disabled = true;
    try { await action(button.dataset.action, button); } finally { if (button.isConnected) button.disabled = false; if(['group-sort','group-order-undo'].includes(button.dataset.action))updateGroupOrderControls();if(button.hasAttribute('data-selection-required'))updateSelectionCount();if(button.hasAttribute('data-group-selection-required'))updateGroupSelection(state); }
    return;
  }
  const row = event.target.closest('[data-record]');
  if (row?.classList.contains('group-collection-row')) {
    const id = row.dataset.record;
    if (event.ctrlKey || event.metaKey || event.shiftKey) {
      event.preventDefault();
      return selectCatalogGroups(event, id);
    }
    state.groupCatalogAnchor = id;
  }
  if (row && state.editor?.id!==row.dataset.record) return selectRecord(row.dataset.record);
}
function toggleGroupTools() {
  const panel = $('#group-tools');
  const trigger = $('[aria-controls=group-tools]');
  if (panel.matches(':popover-open')) {
    panel.hidePopover();
    trigger.focus();
    return;
  }
  panel.ontoggle = () => trigger.setAttribute('aria-expanded', String(panel.matches(':popover-open')));
  panel.showPopover({source: trigger});
  const anchor = trigger.getBoundingClientRect();
  const left = Math.max(8, Math.min(anchor.right - panel.offsetWidth, document.documentElement.clientWidth - panel.offsetWidth - 8));
  const top = anchor.bottom + panel.offsetHeight + 8 <= innerHeight ? anchor.bottom + 6 : Math.max(8, anchor.top - panel.offsetHeight - 6);
  Object.assign(panel.style, {left: `${left}px`, top: `${top}px`});
  $('#group-open-target', panel).focus({preventScroll: true});
}

let movingSavedGroup = false;
async function moveSavedGroup(id, direction, targetId) {
  if (movingSavedGroup || state.view !== 'groups' || state.q.trim()) return;
  const epoch = viewEpoch;
  movingSavedGroup = true;
  try {
    if (state.dirty && !await flushEditor()) return;
    if (viewEpoch !== epoch || state.q.trim()) return;
    const result = await rpc('moveSavedGroup', {id, direction, targetId, folderId: state.folderId});
    if (!result.moved || viewEpoch !== epoch || state.q.trim()) return;
    state.page = Math.floor(result.index / 50);
    await renderCatalog();
    const row = [...content.querySelectorAll('.group-collection-row')].find(item => item.dataset.record === id);
    row?.querySelector('[data-group-collection-grip]')?.focus();
    toast('묶음 순서를 저장했습니다.');
  } finally { movingSavedGroup = false; }
}
function openSavedGroupMenu(button, x, y) {
  const id = button.closest('[data-record]').dataset.record;
  const index = state.rows.findIndex(row => row.id === id) + state.page * 50;
  const searching = Boolean(state.q.trim());
  const rect = button.getBoundingClientRect();
  const selected = state.groupCatalogSelection;
  const batch = selected.has(id) && selected.size > 1;
  mouseMenu.open([
    ...(batch ? [{ label: `선택한 묶음 ${selected.size}개 합치기…`, run: mergeSelectedGroups }] : []),
    {label: '맨 위로 이동', disabled: searching || index === 0, run: () => moveSavedGroup(id, 'top')},
    {label: '한 칸 위로 이동', disabled: searching || index === 0, run: () => moveSavedGroup(id, 'up')},
    {label: '한 칸 아래로 이동', disabled: searching || index >= state.groupCount - 1, run: () => moveSavedGroup(id, 'down')},
    {label: '맨 아래로 이동', disabled: searching || index >= state.groupCount - 1, run: () => moveSavedGroup(id, 'bottom')},
    {label: batch ? '이 묶음만 폴더로 이동…' : '폴더로 이동…', run: () => assignGroupFolder([id])},
    {label: batch ? '이 묶음만 휴지통으로 이동' : '묶음을 휴지통으로 이동', danger: true, run: () => trashSavedRecord(id)}
  ], x ?? rect.left, y ?? rect.bottom + 4, button);
}

let draggedGroup = null, groupDropTarget = null;
function groupDropDirection(row, y) {
  const rect = row.getBoundingClientRect();
  return y < rect.top + rect.height / 2 ? 'before' : 'after';
}
function clearGroupDrop() {
  groupDropTarget?.removeAttribute('data-group-drop');
  groupDropTarget = null;
}
content.addEventListener('dragstart', event => {
  const row = event.target.closest('.group-collection-row');
  if (!row) return;
  const control = event.target.closest('button, input, a');
  if (!row.draggable || state.q.trim() || movingSavedGroup || (control && !control.hasAttribute('data-group-collection-grip'))) {
    event.preventDefault();
    return;
  }
  draggedGroup = row;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', draggedGroup.dataset.record);
});
content.addEventListener('dragover', event => {
  if (!draggedGroup?.isConnected || state.q.trim()) return;
  const row = event.target.closest('.group-collection-row');
  clearGroupDrop();
  if (!row || row === draggedGroup) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  groupDropTarget = row;
  row.dataset.groupDrop = groupDropDirection(row, event.clientY);
});
content.addEventListener('dragleave', event => {
  if (groupDropTarget && !groupDropTarget.contains(event.relatedTarget)) clearGroupDrop();
});
content.addEventListener('drop', event => {
  const row = event.target.closest('.group-collection-row');
  const source = draggedGroup;
  draggedGroup = null;
  clearGroupDrop();
  if (source) event.preventDefault();
  if (!source?.isConnected || !row || source === row) return;
  moveSavedGroup(source.dataset.record, groupDropDirection(row, event.clientY), row.dataset.record).catch(error => toast(error.message, true));
});
content.addEventListener('dragend', () => {
  draggedGroup = null;
  clearGroupDrop();
});
async function changeGroupOrder(order,{undo=false,focusIndex,focusAction}={}) {
  if(!state.editor || state.editor.type!=='group' || state.editor.deletedAt)return;
  if(state.groupAppending)throw new Error('탭 추가를 완료한 뒤 순서를 바꿔주세요.');
  if(state.groupQuery||state.groupScope)throw new Error('검색이나 로컬·웹 필터를 끈 뒤 순서를 바꿔주세요.');
  const record=editorData(),length=record.tabs.length;
  if(order.length!==length || new Set(order).size!==length || order.some(i=>!Number.isInteger(i)||i<0||i>=length))throw new Error('목록이 변경되었습니다. 묶음을 다시 선택하세요.');
  if(order.every((value,index)=>value===index))return;
  if (!undo) rememberGroupTabs();
  const previousSelection=state.groupSelection;
  state.editor={...record,tabs:order.map(i=>record.tabs[i])};
  state.groupSelection=new Set(order.map((oldIndex,newIndex)=>previousSelection.has(oldIndex)?newIndex:null).filter(i=>i!==null));
  const inverse=Array.from({length});order.forEach((oldIndex,newIndex)=>{inverse[oldIndex]=newIndex;});
  state.groupUndo=undo?null:inverse;state.dirty=true;editSequence++;clearTimeout(saveTimer);
  if(focusIndex!==undefined)state.groupShown=Math.max(state.groupShown||50,Math.ceil((focusIndex+1)/50)*50);
  renderGroupList();updateGroupSelection(state);updateGroupOrderControls();
  if(focusIndex!==undefined){const button=$(`[data-group-row="${focusIndex}"] [data-action="${focusAction}"]`)||$(`[data-group-row="${focusIndex}"] [data-action=group-tab-menu]`);button?.focus({preventScroll:true});button?.scrollIntoView({block:'nearest'});}
  if($('#save-status'))$('#save-status').textContent='순서 저장 중…';
  await saveEditor(true);
}
function updateGroupOrderControls() {
  const restricted=!!state.groupQuery||!!state.groupScope||!!state.editor?.deletedAt;
  const sort=$('[data-action=group-sort]'),undo=$('[data-action=group-order-undo]');
  const canUndo=!restricted && ((state.groupPast?.length || 0) > 0 || !!state.groupUndo);
  if(sort)sort.disabled=restricted;if(undo){undo.disabled=!canUndo;undo.hidden=!canUndo;}
}
function renderGroupList() {
  if(state.editor?.type==='group' && $('#group-list-content')) $('#group-list-content').innerHTML=groupTabList(state.editor,state);
  updateGroupOrderControls();updateGroupSelection(state);
}
function dirtyEditor(target) {
  if (!state.editor) return;
  if (target.dataset.noteIndex !== undefined) {
    state.editor.tabs[Number(target.dataset.noteIndex)].note = target.value;
    const summary=target.closest('details')?.querySelector('summary');
    if(summary){summary.replaceChildren();const label=document.createElement('span');label.textContent=target.value?'메모':'탭 메모 추가';summary.append(label);if(target.value){const preview=document.createElement('span');preview.className='group-note-preview';preview.textContent=target.value.slice(0,120);summary.append(preview);}}
    if($('#group-note-count'))$('#group-note-count').textContent=state.editor.tabs.filter(tab=>tab.note).length;
  }
  if(target.name==='note' && $('#editor [data-group-memo-preview]'))$('#editor [data-group-memo-preview]').textContent=target.value||'눌러서 메모를 작성하세요.';
  state.editor = editorData();
  state.dirty = true; editSequence++; if ($('#save-status')) $('#save-status').textContent = state.editor.id ? '작성 중…' : '아직 저장하지 않았습니다.';
  clearTimeout(saveTimer);
  if (state.editor.id) saveTimer = setTimeout(() => saveEditor(true).catch(error => { if ($('#save-status')) $('#save-status').textContent = `저장 실패 · ${error.message}`; toast(error.message, true); }), 800);
}
document.addEventListener('click', event => handleClick(event).catch(error => toast(error.message, true)));
installGroupDrag({
  getState:()=>({editor:state.editor,query:state.groupQuery||!!state.groupAppending,sequence:editSequence}),
  onMove:(from,slot)=>{
    const selected=selectedGroupIndices();
    const moving=selected.includes(from)?selected:[from];
    const order=moving.length>1?moveSelection(state.editor.tabs.length,moving,slot):tabDropOrder(state.editor.tabs.length,from,slot);
    return changeGroupOrder(order,{focusIndex:order.indexOf(from),focusAction:'group-single-open'});
  },
  onError:error=>toast(error.message,true),
  onMore:()=>{
    const list=$('#group-tabs');if(!list||state.groupQuery||!state.editor||state.groupShown>=state.editor.tabs.length)return;
    const count=list.children.length;state.groupShown=Math.min(state.editor.tabs.length,(state.groupShown||50)+50);
    const template=document.createElement('template');template.innerHTML=groupTabList(state.editor,state);
    const expanded=template.content.querySelector('#group-tabs');
    for(const row of [...expanded.children].slice(count))list.append(row);
    const caption=$('.group-list-count');if(caption)caption.textContent=template.content.querySelector('.group-list-count').textContent;
    if(state.groupShown>=state.editor.tabs.length)$('[data-action=group-more]')?.remove();
  }
});

document.addEventListener('contextmenu',recordContextMenu);
document.addEventListener('dblclick', event => {
  if (event.target.closest('button, input, textarea, select, a')) return;
  const row = event.target.closest('[data-record]');
  if (!row || row.classList.contains('group-collection-row')) return;
  const record = catalogLinks().find(r => r.id === row.dataset.record);
  if (record && !record.deletedAt) beginOpen([record]).catch(error => toast(error.message, true));
});
document.addEventListener('keydown', event => {
  if (event.key === 'Enter' && event.target.matches('[data-record]') && !(event.ctrlKey || event.metaKey)) selectRecord(event.target.dataset.record).catch(error => toast(error.message, true));
  if (event.target.closest('input, textarea, select, [contenteditable]') || document.querySelector('dialog[open]')) return;
  const key = event.key.toLowerCase();
  if (key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const searchBox = $('#search, #group-search, #bookmark-search', content);
    if (searchBox) { event.preventDefault(); searchBox.focus(); searchBox.select(); }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && key === 'a') {
    if (state.view === 'groups') {
      event.preventDefault();
      const inCollection = event.target.closest('.group-collection');
      if (!inCollection && state.editor?.type === 'group') {
        state.groupSelection = new Set(groupTabIndices(state.editor.tabs, state.groupQuery, state.groupScope));
        state.groupAnchor = [...state.groupSelection].at(-1) ?? null;
        updateGroupSelection(state);
      } else {
        state.groupCatalogAnchor = null;
        state.groupCatalogSelection = new Set(state.rows.map(row => row.id));
        updateGroupCatalogSelection();
      }
      return;
    }
    if (isCatalog()) {
      event.preventDefault();
      state.catalogSelection = new Set(pageCatalogRows().map(r => r.id));
      updateCatalogSelection();
      return;
    }
  }
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isCatalog() && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const rows = [...content.querySelectorAll('[data-record]')];
    if (rows.length) {
      event.preventDefault();
      const focused = document.activeElement?.closest('[data-record]');
      const currentIdx = focused ? rows.indexOf(focused) : rows.findIndex(r => r.dataset.record === state.editor?.id);
      const nextIdx = currentIdx < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, currentIdx + (event.key === 'ArrowDown' ? 1 : -1)));
      const nextRow = rows[nextIdx];
      nextRow.focus({ preventScroll: false });
      const nextId = nextRow.dataset.record;
      if (state.view !== 'groups') {
        if (!event.shiftKey) state.catalogSelection.clear();
        state.catalogSelection.add(nextId);
        updateCatalogSelection();
      } else if (event.shiftKey) {
        state.groupCatalogSelection.add(nextId);
        updateGroupCatalogSelection();
      }
      selectRecord(nextId).catch(error => toast(error.message, true));
      return;
    }
  }
  if (event.key === 'F2' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const folderBtn = document.activeElement?.closest('#folders [data-action=folder-view]');
    if (folderBtn) { event.preventDefault(); renameSidebarFolder(folderBtn.dataset.id).catch(error => toast(error.message, true)); return; }
    const targetId = document.activeElement?.closest('[data-record]')?.dataset.record || state.editor?.id || [...state.catalogSelection][0];
    if (targetId && isCatalog() && state.view !== 'trash') {
      event.preventDefault();
      focusRecordRename(targetId).catch(error => toast(error.message, true));
      return;
    }
  }
  if (event.key === 'Delete' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    if (['inbox', 'favorites', 'archive'].includes(state.view)) {
      if (state.catalogSelection.size) { event.preventDefault(); action('catalog-trash').catch(error => toast(error.message, true)); return; }
      if (state.editor?.id) { event.preventDefault(); trashSavedRecord(state.editor.id).catch(error => toast(error.message, true)); return; }
    }
    if (state.view === 'groups' && state.editor?.type === 'group' && state.groupSelection.size && !event.target.closest('.group-collection')) {
      event.preventDefault();
      action('group-delete-selected').catch(error => toast(error.message, true));
      return;
    }
  }
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && isCatalog() && state.view !== 'groups' && state.view !== 'trash') {
    const links = selectedCatalogLinks();
    const targetLinks = links.length ? links : (state.editor?.url ? [state.editor] : []);
    if (targetLinks.length) { event.preventDefault(); beginOpen(targetLinks).catch(error => toast(error.message, true)); return; }
  }
  if ((event.ctrlKey || event.metaKey) && key === 'c' && !window.getSelection()?.toString()) {
    if (isCatalog() && state.view !== 'groups') {
      const links = selectedCatalogLinks();
      const targetLinks = links.length ? links : (state.editor?.url ? [state.editor] : []);
      if (targetLinks.length) { event.preventDefault(); copyToClipboard(copyText(targetLinks), `${targetLinks.length}개 URL 복사 완료`).catch(error => toast(error.message, true)); return; }
    }
    if (state.view === 'groups' && state.editor?.type === 'group' && state.groupSelection.size) {
      event.preventDefault();
      const tabs = selectedGroupTabs();
      if (tabs.length) copyToClipboard(copyText(tabs), `${tabs.length}개 URL 복사 완료`).catch(error => toast(error.message, true));
      return;
    }
  }
  if (event.key === 'Escape' && !document.body.classList.contains('group-drag-active')) {
    if (mouseMenu.isOpen) { mouseMenu.hide(); return; }
    if (state.editor?.type === 'group' && state.groupSelection.size && !event.target.closest('.group-collection')) { state.groupSelection.clear(); updateGroupSelection(state); }
    else if (state.groupCatalogSelection.size) { clearCatalogGroups(); updateGroupCatalogSelection(); }
    else if (state.catalogSelection.size) { state.catalogSelection.clear(); updateCatalogSelection(); }
    else if (selectedFolders.size) { selectedFolders.clear(); folderSelectionAnchor = null; drawFolderSelection(); }
    else if (state.editor && state.view !== 'groups') { action('close-editor').catch(error => toast(error.message, true)); }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey && state.editor?.type !== 'group' && state.init?.protectUndo) {
    event.preventDefault();
    action('undo-protect').catch(error => toast(error.message, true));
    return;
  }
  if (state.editor?.type !== 'group') return;
  if ((event.ctrlKey || event.metaKey) && key === 'z' && !event.shiftKey && (state.groupPast?.length || state.groupUndo || state.groupDeleteUndo)) { event.preventDefault(); undoGroupHistory().catch(error => toast(error.message, true)); }
  if ((event.ctrlKey || event.metaKey) && (key === 'y' || (event.shiftKey && key === 'z')) && state.groupFuture?.length) { event.preventDefault(); redoGroupHistory().catch(error => toast(error.message, true)); }
});
document.addEventListener('input', event => {
  const target = event.target;
  if (target.id === 'group-search') {state.groupQuery=target.value;state.groupShown=50;renderGroupList();}
  if (target.id === 'url-input') { clearTimeout(parseTimer); parseTimer = setTimeout(parseBulk, 180); }
  if (target.id === 'search') { state.q = target.value; state.page = 0; clearTimeout(searchTimer); searchTimer = setTimeout(() => renderCatalog().catch(error => toast(error.message, true)), 250); }
  if (target.id === 'bookmark-search') { resetBookmarkSelection(); state.q = target.value; renderBookmarkRows(); }
  if (target.closest('#editor-form') || target.dataset.noteIndex !== undefined) dirtyEditor(target);
});
document.addEventListener('change', event => {
  const t = event.target;
  const run = async () => {
    if(t.id==='group-catalog-all'){state.groupCatalogAnchor=null;state.groupCatalogSelection=t.checked?new Set(state.rows.map(row=>row.id)):new Set();updateGroupCatalogSelection();}

    if(t.id==='group-select-all-toggle'){state.groupSelection=t.checked?new Set(groupTabIndices(state.editor.tabs,state.groupQuery,state.groupScope)):new Set();updateGroupSelection(state);}
    if (t.id === 'group-open-target')state.groupTarget=t.value;
    if (t.id === 'group-skip-existing' || t.id === 'group-skip-list') {
      state.groupSkip = t.checked;
      const other = $(t.id === 'group-skip-existing' ? '#group-skip-list' : '#group-skip-existing');
      if (other) other.checked = t.checked;
    }
    if (t.id === 'group-full-urls') {state.groupFullUrls=t.checked;$('#group-tabs')?.classList.toggle('full-urls',t.checked);}
    if (t.id === 'dedupe') parseBulk();
    if (t.dataset.catalogSelect) { t.checked ? state.catalogSelection.add(t.dataset.catalogSelect) : state.catalogSelection.delete(t.dataset.catalogSelect); updateCatalogSelection(); }
    if(t.id==='bookmark-folder')state.bookmarkFolder=t.value;
    if (t.id === 'bookmark-file' && t.files[0]) await loadBookmarkFile(t.files[0]);
    if (t.id === 'bookmark-sort') { state.bookmarkSort = t.value; state.page = 0; state.selection.clear(); renderBookmarkRows(); }
    if (t.id === 'bookmark-keep-folders') {
      const old = state.bookmarkKeepFolders ?? state.init.settings.preserveBookmarkFolders;
      state.bookmarkKeepFolders = t.checked;
      t.disabled = true;
      try { await rpc('settings', { preserveBookmarkFolders: t.checked }); }
      catch (error) { state.bookmarkKeepFolders = old; t.checked = old; throw error; }
      finally { t.disabled = bookmarkImportRunning(); }
    }
    if (t.id === 'tab-scope') { state.tabAll = t.value === 'all'; state.page = 0; state.selection.clear(); await renderTabs(true); }
    if (t.dataset.selectIndex !== undefined) { const i = Number(t.dataset.selectIndex); t.checked ? state.selection.add(i) : state.selection.delete(i); updateSelectionCount(); }
    if (t.dataset.groupIndex !== undefined) { const i = Number(t.dataset.groupIndex); t.checked ? state.groupSelection.add(i) : state.groupSelection.delete(i); state.groupAnchor = i; updateGroupSelection(state); }
    if (t.dataset.setting) {
      const key = t.dataset.setting, value = t.checked;
      savingSettings.add(key);
      t.disabled = true;
      try {
        const updated = await rpc('settings',{[key]:value});
        t.checked = updated[key];
        await refreshInit();
        toast('설정을 저장했습니다.');
      } catch (error) {
        t.checked = Boolean(state.init.settings[key]);
        throw error;
      } finally {
        savingSettings.delete(key);
        t.disabled = false;
      }
    }
    if (t.id === 'import-file') {
      state.importRaw = null; $('#import-apply').disabled = true;
      const file = t.files[0]; if (!file) return;
      if (file.size > LIMITS.backup) throw new Error(`파일은 ${sizeText(LIMITS.backup)} 이하로 넣어주세요.`);
      const raw = await file.text(); const result = await rpc('import', { raw, apply: false }); state.importRaw = raw;
      $('#import-preview').textContent = `전체 ${result.total}개 · 추가 ${result.added}개 · 중복/동일 ${result.skipped}개. 기존 자료는 유지합니다.`; $('#import-apply').disabled = false;
    }
  };
  run().catch(error => toast(error.message, true));
});
document.addEventListener('submit', async event => {
  if (event.defaultPrevented) return;
  const form = event.target;
  if (form.id === 'editor-form') { event.preventDefault(); return saveEditor(false).catch(error => toast(error.message, true)); }
  if (!form.matches('[data-page-jump]')) return;
  event.preventDefault();
  const page = form.elements.page.valueAsNumber, view = state.view;
  if (!Number.isSafeInteger(page) || !form.checkValidity()) return;
  clearTimeout(searchTimer);
  state.page = page - 1;
  try {
    if (view === 'bookmarks') renderBookmarkRows();
    else if (view === 'tabs') await renderTabs(true);
    else if (isCatalog()) await renderCatalog();
    if (view === state.view) $('.pagination [name=page]', content)?.focus({ preventScroll: true });
  } catch (error) { toast(error.message, true); }
});
$('#save-all-folder').addEventListener('click',()=>managerReady.then(()=>action('save-all-folder')).catch(error=>toast(error.message,true)));
$('#copy-all').addEventListener('click', () => copyTabs().catch(error => toast(error.message, true)));
$('#checkpoint').addEventListener('click', () => checkpoint().catch(error => toast(error.message, true)));
$('#add-link').addEventListener('click', () => action(state.view==='groups'?'group-new':'new-link').catch(error => toast(error.message, true)));
$('#add-folder').addEventListener('click', async () => { const title = prompt('새 폴더 이름'); if (title) try { await rpc('folder', { title }); await refreshInit(); } catch (error) { toast(error.message, true); } });
async function syncLibraryView() {
  if (!state.init) await managerReady;
  await Promise.all([refreshInit(),refreshJob()]);
  const interacting = () => state.dirty || state.groupDeleting || mouseMenu.isOpen
    || draggedGroup?.isConnected || movingSavedGroup || document.activeElement?.closest('#editor')
    || document.querySelector('.group-add-dialog[open]') || document.body.classList.contains('group-drag-active');
  if (!isCatalog() || interacting()) return;
  if (state.folderId && !state.init.folders.some(folder => folder.id === state.folderId)) return navigate(state.view);
  const view = state.view, id = state.editor?.id;
  if (id) {
    let fresh; try { fresh = await rpc('get',{id}); } catch { fresh = null; }
    if (state.view !== view || state.editor?.id !== id || interacting()) return;
    if(fresh?.rev!==state.editor?.rev)state.groupUndo=null;
    const folderIds = view === 'saved-bookmarks' && state.folderId ? folderScope(state.init.folders, state.folderId) : null;
    state.editor = fresh && matchRecord(fresh,{view,folderId:state.folderId,folderIds,q:state.q}) ? fresh : null;
  }
  await renderCatalog();
}
chrome.runtime.onMessage.addListener(message => {
  if (message?.event === 'closed-note') {
    $('.closed-note')?.dispatchEvent(new CustomEvent('note-status',{detail:message.status}));
    return;
  }
  if(message?.event==='changed'&&message.topic==='sync-state'){
    $('.drive-add-sync')?.dispatchEvent(new Event('sync-refresh'));
    return;
  }
  if (message?.event !== 'changed' || document.hidden) return;
  pendingTopics.add(message.topic || 'library');
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    const due = [...pendingTopics];
    pendingTopics.clear();
    const work = syncWork(due, state.view);
    (work === 'library' ? syncLibraryView() : work === 'job' ? refreshJob() : Promise.all([refreshInit(), refreshJob()])).catch(error => toast(error.message, true));
  }, 250);
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (managerTabId === undefined || message?.targetId !== managerTabId || sender.id !== chrome.runtime.id) return;
  if (!privateContext && message.event === 'drawer-view' && Object.hasOwn(pages, message.view)) {
    reply({ accepted: true });
    if (state.view === message.view && state.baseWindowId === message.windowId && message.view !== 'offline') return;
    if (document.querySelector('dialog[open]') || bookmarkImportRunning()) return;
    const previousWindow = state.baseWindowId;
    state.baseWindowId = message.windowId;
    void navigate(message.view, '', { tabId: message.tabId }).then(opened => {
      if (!opened) state.baseWindowId = previousWindow;
    }).catch(error => toast(error.message, true));
    return;
  }
  if (!privateContext || message.event !== 'private-archive-view' || !['archive','offline'].includes(message.view)) return;
  reply({ accepted: true });
  const extra = message.extra || {};
  void navigate(message.view,'',{
    tabId: Number(extra.tab) || undefined, analyze: extra.analyze === '1', autoStore: extra.archive === '1'
  }).then(opened=>{
    if (opened && extra.contextError) toast(extra.contextError,true);
    else if (opened && extra.contextResult) toast(extra.contextResult);
  })
    .catch(error=>toast(error.message,true));
});
document.addEventListener('visibilitychange', () => {
  clearTimeout(jobTimer);
  if (document.hidden) return;
  refreshJob().catch(error => toast(error.message, true));
  syncLibraryView().catch(error => toast(error.message, true));
});
window.addEventListener('beforeunload', event => { if (state.dirty || markdownNotes?.dirty() || archiveBusy() || bookmarkImportRunning()) { event.preventDefault(); event.returnValue = ''; } });
window.addEventListener('pagehide', () => { disposeArchive(); state.bookmarkFile?.controller?.abort(); [parseTimer, searchTimer, saveTimer, jobTimer, syncTimer].forEach(clearTimeout); state.importRaw = null; state.rows = []; state.editor = null; folderRows = []; catalogPaintKey = ''; }, { once: true });
initializeDialogs();
managerReady = Promise.all([
  refreshInit(),
  state.baseWindowId ? null : chrome.windows.getCurrent().then(window => { state.baseWindowId = window.id; }),
  chrome.tabs.getCurrent().then(tab => { managerTabId = tab?.id; }),
]);
for (const button of document.querySelectorAll('.sidebar button[data-view]')) button.disabled = false;
document.dispatchEvent(new Event('drawer-manager-ready'));
async function init() {
  document.querySelectorAll('.version').forEach(el => { el.textContent = chrome.runtime.getManifest().version; });
  await managerReady;
  const folderId = ['inbox', 'favorites', 'saved-bookmarks', 'groups'].includes(state.view) && state.init.folders.some(folder => folder.id === params.get('folder')) ? params.get('folder') : '';
  if (!viewEpoch) await navigate(state.view, folderId, {
    archiveFolder: state.view === 'archive' && params.get('panel') === 'folder',
    tabId: Number(params.get('tab')) || undefined,
    analyze: params.get('analyze') === '1',
    autoStore: params.get('archive') === '1'
  });
  await refreshJob();
  if (params.has('favoriteResult')) toast(Number(params.get('favoriteResult')) ? `${params.get('favoriteResult')}개 링크를 즐겨찾기에 반영했습니다.` : '이미 즐겨찾기에 저장된 주소입니다.');
  if (params.has('favoriteError')) { const error = (await chrome.storage.session.get('favoriteContextError')).favoriteContextError; await chrome.storage.session.remove('favoriteContextError'); toast(error || '즐겨찾기 추가에 실패했습니다.',true); }
  if (params.has('contextResult')) toast(params.get('contextResult'));
  if (params.has('contextError')) toast(params.get('contextError'), true);
}
init().catch(error => { content.innerHTML = `<div class="notice error">${esc(error.message)}</div>`; toast(error.message, true); });
