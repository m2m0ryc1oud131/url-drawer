import { folderHierarchy, OPEN_TARGETS } from './core.js';
import { installTheme } from './theme.js';
import { getLocale, installI18n, translateText } from './i18n.js';

export { SEASON_THEME_STORAGE_KEY, SEASON_THEME_MODE_KEY, activeSeasonTheme, msUntilNextLocalDay, resolveSeasonThemeMode } from './season-theme.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const dateText = value => new Date(value).toLocaleString(getLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
export const bookmarkDateText = value => new Date(value).toLocaleString(getLocale(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export const sizeText = value => value >= 1048576 ? `${(value / 1048576).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`;
export function openTargetOptions(selected, defaultTarget) {
  const options = Object.entries(OPEN_TARGETS);
  if (defaultTarget) options.unshift(['', `기본 설정 · ${OPEN_TARGETS[defaultTarget]}`]);
  return options.map(([value,label]) => `<option value="${value}" ${value === selected ? 'selected' : ''}>${label}</option>`).join('');
}
export async function rpc(action, data = {}) {
  const result = await chrome.runtime.sendMessage({ action, data });
  if (!result?.ok) throw new Error(result?.error || '확장 연결이 끊겼습니다. 확장을 다시 로드한 경우 이 화면도 새로고침하세요.');
  return result.value;
}
let toastTimer;
export function toast(message, error = false) {
  const box = $('#toast'); box.textContent = translateText(String(message ?? '')); box.className = `toast visible${error ? ' error' : ''}`;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { box.className = 'toast'; }, error ? 8000 : 4500);
}
export async function copyToClipboard(text, label = '') {
  if (!text) throw new Error('복사할 HTTP(S) 주소가 없습니다.');
  try { await navigator.clipboard.writeText(text); toast(label || 'URL을 복사했습니다.'); return true; }
  catch {
    const dialog = $('#copy-dialog');
    $('#copy-fallback').value = text; dialog.showModal(); $('#copy-fallback').focus(); $('#copy-fallback').select();
    return false;
  }
}
export function download(data, name, type = 'application/json') {
  const blob = new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], { type });
  const url = URL.createObjectURL(blob), anchor = document.createElement('a');
  anchor.href = url; anchor.download = name; document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const fileName = (prefix, ext = 'json') => `${prefix}-${new Date().toLocaleDateString('sv-SE')}.${ext}`;
export function folderOptions(folders, selected = '') {
  return `<option value="">미분류</option>${folderHierarchy(folders).map(({folder,depth}) => `<option value="${esc(folder.id)}" ${folder.id === selected ? 'selected' : ''}>${'　'.repeat(Math.min(depth,12))}${depth ? '↳ ' : ''}${esc(folder.title)}</option>`).join('')}`;
}
export function pageJump(page, pages) {
  return `<form class="page-jump" data-page-jump><input name="page" type="number" inputmode="numeric" min="1" max="${pages}" value="${page + 1}" required aria-label="이동할 페이지 번호"><small>/ <output>${pages}</output></small><button type="submit">이동</button></form>`;
}
export function updatePageJump(form, page, pages) {
  form.hidden = pages < 2;
  form.elements.page.max = pages;
  form.elements.page.value = page + 1;
  form.querySelector('output').value = pages;
}
export function pagination(page, total, previous, next, size = 50) {
  const pages = Math.max(1, Math.ceil(total / size));
  return `<div class="pagination"><button type="button" data-action="${previous}" ${page === 0 ? 'disabled' : ''}>← 이전</button><span class="sr-only" aria-live="polite">${page + 1} / ${pages}</span>${pages > 1 ? pageJump(page, pages) : '<small>1 / 1</small>'}<button type="button" data-action="${next}" ${page + 1 >= pages ? 'disabled' : ''}>다음 →</button></div>`;
}
export function initializeDialogs() {
  installTheme();
  installI18n();
  document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
  window.addEventListener('pagehide', () => clearTimeout(toastTimer), { once: true });
}
export function editTitleDialog({ heading, label, title = '', note, memo, exportMemo, commit }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'folder-dialog';
  dialog.setAttribute('aria-label', heading);
  const markdown = memo !== undefined;
  dialog.innerHTML = `<form><h2></h2><label><span></span><input name="title" required maxlength="200" autofocus></label>
    ${markdown ? '<label>마크다운 메모<textarea name="memo" rows="8" maxlength="20000" placeholder="## 다시 볼 내용&#10;&#10;- [ ] 할 일"></textarea></label>' : note === undefined ? '' : '<label>메모<textarea name="note" rows="3" maxlength="500"></textarea></label>'}
    <p class="small error-text" role="alert" hidden></p><div class="toolbar">${exportMemo ? '<button data-export-memo type="button">메모 내려받기 (.md)</button>' : ''}<button data-edit-cancel type="button">취소</button><button type="submit" class="primary">저장</button></div></form>`;
  const form = dialog.querySelector('form'), field = form.elements.title;
  const message = form.querySelector('[role=alert]'), cancel = form.querySelector('[data-edit-cancel]'), save = form.querySelector('[type=submit]');
  form.querySelector('h2').textContent = heading;
  form.querySelector('label span').textContent = label;
  field.value = title;
  if (form.elements.note) form.elements.note.value = note;
  if (form.elements.memo) form.elements.memo.value = memo;
  if (exportMemo) form.querySelector('[data-export-memo]').onclick = () => exportMemo(Object.fromEntries(new FormData(form)));
  cancel.onclick = () => dialog.close();
  dialog.addEventListener('cancel', event => { if (save.disabled) event.preventDefault(); });
  form.onsubmit = async event => {
    event.preventDefault();
    if (save.disabled) return;
    if (!field.value.trim()) { message.textContent = `${label}을 입력하세요.`; message.hidden = false; field.focus(); return; }
    const values = Object.fromEntries(new FormData(form));
    cancel.disabled = save.disabled = true;
    message.hidden = true;
    try { await commit(values); dialog.close('saved'); }
    catch (error) { message.textContent = error.message; message.hidden = false; cancel.disabled = save.disabled = false; }
  };
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'saved'); }, { once: true }));
  dialog.showModal();
  return closed;
}
export function createMouseMenu() {
  const menu = document.createElement('div'); menu.className = 'mouse-menu'; menu.setAttribute('role','menu'); menu.hidden = true; document.body.append(menu);
  let actions = [], anchor = null, anchorRect = null;
  const hide = () => { menu.hidden = true; menu.replaceChildren(); actions = []; anchor = anchorRect = null; };
  const hideOnScroll = () => {
    if (menu.hidden) return;
    if (anchor?.isConnected) {
      const rect = anchor.getBoundingClientRect();
      if (rect.top === anchorRect.top && rect.left === anchorRect.left) return;
    }
    hide();
  };
  const outside = event => { if (!menu.contains(event.target)) hide(); };
  const keydown = event => {
    if (menu.hidden) return;
    if (['Escape','Tab'].includes(event.key)) { hide(); return; }
    if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault(); const buttons = [...menu.querySelectorAll('button:not(:disabled)')], index = buttons.indexOf(document.activeElement);
      buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length-1 : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
    }
  };
  menu.addEventListener('click', event => {
    const button = event.target.closest('[data-menu-index]'); if (!button || button.disabled) return;
    const run = actions[Number(button.dataset.menuIndex)]?.run; hide();
    Promise.resolve().then(run).catch(error => toast(error.message,true));
  });
  document.addEventListener('pointerdown',outside,true); document.addEventListener('keydown',keydown); document.addEventListener('scroll',hideOnScroll,true); window.addEventListener('resize',hide);
  const dispose = () => { hide(); document.removeEventListener('pointerdown',outside,true); document.removeEventListener('keydown',keydown); document.removeEventListener('scroll',hideOnScroll,true); window.removeEventListener('resize',hide); menu.remove(); };
  window.addEventListener('pagehide',dispose,{ once:true });
  return {
    hide, dispose,
    get isOpen() { return !menu.hidden; },
    open(items,x,y,source) {
      hide(); actions = items;
      anchor = source ?? null;
      anchorRect = anchor?.getBoundingClientRect();
      items.forEach((item,index) => { const button = document.createElement('button'); button.textContent = item.label; button.dataset.menuIndex = String(index); button.setAttribute('role','menuitem'); button.disabled = !!item.disabled;if(item.danger)button.classList.add('danger'); menu.append(button); });
      menu.hidden = false; const width = document.documentElement.clientWidth, height = window.innerHeight;
      menu.style.left = `${Math.max(6,Math.min(x,width-menu.offsetWidth-6))}px`; menu.style.top = `${Math.max(6,Math.min(y,height-menu.offsetHeight-6))}px`;
      menu.querySelector('button:not(:disabled)')?.focus({preventScroll:true});
    }
  };
}
