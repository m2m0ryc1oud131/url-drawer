import { libraryPasswordInfo, unlockLibraryPasswords } from './archive-library.js';

export async function editArchivePasswords(config, entries, initialId = '') {
  const { exists } = await libraryPasswordInfo(config);
  const available = new Map(entries.filter(entry=>!entry.deletedAt).map(entry=>[entry.id,entry]));
  if (!available.size) throw new Error('먼저 페이지를 보관하세요.');
  const dialog = document.createElement('dialog');
  dialog.className = 'folder-dialog archive-password-dialog';
  dialog.setAttribute('aria-labelledby', 'archive-password-title');
  dialog.innerHTML = [
    '<h2 id="archive-password-title">보관본 비밀번호 관리</h2>',
    '<form data-unlock><fieldset>',
    '<label>마스터 비밀번호<input name="master" type="password" maxlength="512" autocomplete="off" required autofocus></label>',
    exists ? '' : '<label>마스터 비밀번호 확인<input name="confirm" type="password" minlength="1" maxlength="512" autocomplete="off" required></label>',
    exists ? '' : '<p class="small muted">이 보관 폴더에 사용할 마스터 비밀번호를 자유롭게 정하세요 (길이 제한 없음).</p>',
    '<button type="submit" class="primary">' + (exists ? '잠금 해제' : '비밀번호 금고 만들기') + '</button>',
    '</fieldset></form>',
    '<div class="archive-vault-layout" data-vault hidden>',
    '<section aria-label="저장한 비밀번호"><label>비밀번호 검색<input type="search" data-vault-search placeholder="이름, 보관본 제목, URL"></label>',
    '<label>보관본 범위<select data-vault-scope><option value="">모든 보관본</option></select></label>',
    '<p class="small muted" data-vault-count aria-live="polite"></p>',
    '<ul class="archive-vault-list" data-vault-list></ul><button type="button" data-vault-more hidden>더 보기</button>',
    '<button type="button" data-vault-add>+ 비밀번호 추가</button></section>',
    '<form data-secret hidden><fieldset><h3 data-vault-editor></h3>',
    '<label>보관본<select name="archive" required><option value="">보관본 선택</option></select></label>',
    '<label>이름<input name="label" type="text" maxlength="100" placeholder="예: 개인 계정" required></label>',
    '<label>페이지 비밀번호<input name="secret" type="password" maxlength="500" autocomplete="off" required></label>',
    '<div class="toolbar"><button type="button" data-reveal aria-pressed="false">보기</button><button type="button" data-copy>복사</button>',
    '<button type="button" class="danger" data-delete hidden>비밀번호 삭제</button><button type="submit" class="primary">변경 저장</button></div>',
    '</fieldset></form></div>',
    '<p data-feedback class="small" role="status" aria-live="polite"></p>',
    '<button type="button" data-password-close>닫기</button>'
  ].join('');
  const get = selector=>dialog.querySelector(selector);
  const unlock = get('[data-unlock]'), master = unlock.elements.master, form = get('[data-secret]');
  const label = form.elements.label, secret = form.elements.secret, archive = form.elements.archive;
  const scope = get('[data-vault-scope]'), query = get('[data-vault-search]'), list = get('[data-vault-list]');
  const feedback = get('[data-feedback]'), close = get('[data-password-close]'), add = get('[data-vault-add]');
  const reveal = get('[data-reveal]'), remove = get('[data-delete]'), more = get('[data-vault-more]');
  const increment = 40;
  for (const entry of available.values()) {
    const option = new Option(entry.title || entry.url,entry.id);
    scope.add(option.cloneNode(true));
    archive.add(option);
  }
  scope.value = available.has(initialId) ? initialId : '';
  if (!exists) master.minLength = 1;
  let vault, values = {}, rows = [], editing = null, shown = increment, busy = false, changed = false;
  const message = (text, error = false) => { feedback.textContent = text; feedback.classList.toggle('error-text', error); };
  const hideSecret = () => { secret.type = 'password'; reveal.setAttribute('aria-pressed','false'); reveal.textContent = '보기'; };
  const task = action => async event => {
    event.preventDefault();
    if (busy) return;
    const fieldsets = [unlock.querySelector('fieldset'),form.querySelector('fieldset')];
    busy = close.disabled = scope.disabled = query.disabled = add.disabled = more.disabled = true;
    for (const fieldset of fieldsets) fieldset.disabled = true;
    message('');
    try { await action(); }
    catch (error) { message(error.message, true); }
    finally {
      busy = close.disabled = scope.disabled = query.disabled = add.disabled = more.disabled = false;
      for (const fieldset of fieldsets) fieldset.disabled = false;
    }
  };

  function displayedRows() {
    const search = query.value.trim().toLowerCase();
    return rows.filter(row=>(!scope.value || scope.value === row.archiveId) && row.search.includes(search));
  }
  function render() {
    const filtered = displayedRows();
    const fragment = document.createDocumentFragment();
    for (const row of filtered.slice(0,shown)) {
      const item = document.createElement('li'), button = document.createElement('button');
      const name = document.createElement('strong'), page = document.createElement('span');
      button.type = 'button';
      button.dataset.credential = row.id;
      button.dataset.archive = row.archiveId;
      button.setAttribute('aria-pressed', String(row.id === editing?.id && row.archiveId === editing?.archiveId));
      name.textContent = row.name;
      page.title = row.url;
      page.textContent = row.title || row.url;
      button.append(name,page);
      item.append(button);
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    get('[data-vault-count]').textContent = filtered.length ? filtered.length + '개' : '맞는 비밀번호가 없어요.';
    more.hidden = filtered.length <= shown;
  }
  function updateRows(stored) {
    values = stored;
    rows = [...available].flatMap(([archiveId,entry])=>(values[archiveId] || []).map(record=>({
      ...record, archiveId, title:entry.title, url:entry.url,
      search:[record.name,entry.title,entry.url].join('\n').toLowerCase()
    })));
    rows.sort((a,b)=>a.name.localeCompare(b.name,'ko') || a.title.localeCompare(b.title,'ko'));
  }
  function showEditor(record = null) {
    editing = record;
    hideSecret();
    form.hidden = false;
    const wanted = record?.archiveId || scope.value || archive.value;
    archive.value = available.has(wanted) ? wanted : available.size === 1 ? available.keys().next().value : '';
    archive.disabled = Boolean(record);
    label.value = record?.name || '';
    secret.value = record?.secret || '';
    remove.hidden = !record;
    get('[data-vault-editor]').textContent = record ? '비밀번호 수정' : '비밀번호 추가';
    render();
  }

  unlock.onsubmit = task(async () => {
    if (!exists && master.value !== unlock.elements.confirm.value) throw new Error('마스터 비밀번호 확인이 일치하지 않습니다.');
    vault = await unlockLibraryPasswords(config,master.value,!exists);
    unlock.reset();
    unlock.hidden = true;
    get('[data-vault]').hidden = false;
    updateRows(vault.values);
    delete vault.values;
    if (scope.value) showEditor(displayedRows()[0] || null);
    else render();
    requestAnimationFrame(()=>(form.hidden ? query : editing ? secret : label).focus());
  });
  query.oninput = scope.onchange = () => { shown = increment; render(); };
  more.onclick = () => { shown += increment; render(); };
  list.onclick = event => {
    const button = event.target.closest('button[data-credential]');
    if (!button || busy) return;
    const record = rows.find(row=>row.id === button.dataset.credential && row.archiveId === button.dataset.archive);
    if (record) { message('');showEditor(record);label.focus(); }
  };
  add.onclick = () => { message('');showEditor();(archive.value ? label : archive).focus(); };
  reveal.onclick = () => {
    if (secret.type === 'text') { hideSecret(); return; }
    secret.type = 'text';
    reveal.setAttribute('aria-pressed','true');
    reveal.textContent = '숨기기';
  };
  get('[data-copy]').onclick = async () => {
    if (!secret.value) return;
    try { await navigator.clipboard.writeText(secret.value); message('비밀번호를 복사했습니다.'); }
    catch { message('클립보드 접근이 제한됐어요. 보기로 표시한 뒤 직접 복사하세요.',true); }
  };
  form.onsubmit = task(async () => {
    const {record,values:updated} = await vault.set(archive.value,editing,{name:label.value,secret:secret.value});
    changed = true;
    updateRows(updated);
    showEditor(rows.find(row=>row.id === record.id && row.archiveId === archive.value));
    message('비밀번호를 저장했습니다.');
  });
  remove.onclick = task(async () => {
    if (!editing || !window.confirm('선택한 비밀번호를 삭제할까요?')) return;
    const {values:updated} = await vault.set(editing.archiveId,editing,null);
    changed = true;
    updateRows(updated);
    showEditor(displayedRows()[0] || null);
    message('비밀번호를 삭제했습니다.');
  });
  close.onclick = () => dialog.close();
  dialog.addEventListener('cancel',event=>{ if (busy) event.preventDefault(); });
  document.body.append(dialog);
  const closed = new Promise(resolve=>dialog.addEventListener('close',()=>{
    unlock.reset();
    secret.value = '';
    values = {};
    rows = [];
    editing = vault = null;
    dialog.remove();
    resolve(changed);
  },{once:true}));
  dialog.showModal();
  return closed;
}
