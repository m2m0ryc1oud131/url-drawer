import { connectLibrary, libraryConfig, libraryPermission } from './archive-library.js';
import { confirmDeletion } from './confirm-delete.js';
import { deleteMarkdownNote, listMarkdownNotes, readMarkdownNote, saveMarkdownNote } from './markdown-notes.js';

export function mountMarkdownNotes(parent) {
  parent.innerHTML = `<section class="panel markdown-notes">
    <div class="toolbar markdown-notes-toolbar">
      <button type="button" id="md-new" class="primary" disabled>+ 새 메모</button>
      <button type="button" id="md-refresh" disabled>목록 새로고침</button>
      <button type="button" id="md-connect" hidden>보관 폴더 연결</button>
    </div>
    <p id="md-location" class="small muted"></p>
    <p id="md-status" class="small" role="status">메모 파일을 확인하는 중…</p>
    <div class="markdown-notes-layout" hidden>
      <div class="markdown-notes-browser">
        <input type="search" id="md-search" aria-label="메모 파일 이름 검색" placeholder="파일 이름 검색">
        <ul id="md-files" aria-label="마크다운 메모 파일"></ul>
        <div id="md-pages" class="toolbar" hidden>
          <button type="button" id="md-prev" aria-label="이전 메모 목록">이전</button>
          <span id="md-page" class="small"></span>
          <button type="button" id="md-next" aria-label="다음 메모 목록">다음</button>
        </div>
      </div>
      <p id="md-empty" class="muted">목록에서 메모를 열거나 새 메모를 만드세요.</p>
      <form id="md-form" hidden>
        <label>파일 이름<input type="text" id="md-title" maxlength="103" required autocomplete="off"></label>
        <label>마크다운<textarea id="md-body" rows="16" maxlength="1048576" spellcheck="false" placeholder="# 제목&#10;&#10;- [ ] 할 일"></textarea></label>
        <div class="toolbar"><button type="submit" id="md-save" class="primary">저장</button>
          <button type="button" id="md-delete" class="danger" hidden>파일 삭제</button></div>
      </form>
    </div>
  </section>`;
  const panel = parent.firstElementChild;
  const get = name => panel.querySelector('#md-' + name);
  const title = get('title'), body = get('body'), list = get('files'), search = get('search');
  let config, connected = false, busy = false, names = [], page = 0, draft = null;
  const perPage = 40;
  const dirty = () => Boolean(draft && (title.value !== draft.title || body.value !== draft.text));
  const canLeave = () => !busy && (!dirty() || confirm('저장하지 않은 내용을 버릴까요?'));
  function status(text = '', error = false) {
    get('status').textContent = text;
    get('status').classList.toggle('error-text', error);
  }
  function controls() {
    panel.setAttribute('aria-busy', String(busy));
    panel.querySelector('.markdown-notes-layout').hidden = !connected;
    get('connect').hidden = connected || busy;
    get('connect').textContent = config ? '폴더 접근 허용' : '보관 폴더 연결';
    get('new').disabled = get('refresh').disabled = busy || !connected;
    title.disabled = body.disabled = search.disabled = busy;
    get('save').disabled = busy || !draft || !title.value.trim() || (!dirty() && Boolean(draft.name));
    get('delete').disabled = busy;
    get('delete').hidden = !draft?.name;
    for (const button of list.querySelectorAll('button')) button.disabled = busy;
  }
  function showDraft(note) {
    draft = note ? { ...note, title: note.name.replace(/\.md$/i, '') } : null;
    get('form').hidden = !draft;
    get('empty').hidden = Boolean(draft);
    title.value = draft?.title || '';
    title.readOnly = Boolean(draft?.name);
    body.value = draft?.text || '';
    controls();
  }
  function drawList() {
    const query = search.value.trim().toLocaleLowerCase();
    const results = names.filter(name => name.toLocaleLowerCase().includes(query));
    const pages = Math.max(1, Math.ceil(results.length / perPage));
    page = Math.min(page, pages - 1);
    const items = results.slice(page * perPage, (page + 1) * perPage).map(name => {
      const item = document.createElement('li'), button = document.createElement('button');
      button.textContent = button.title = name;
      button.type = 'button';
      button.dataset.file = name;
      if (draft?.name === name) button.setAttribute('aria-current', 'true');
      item.append(button);
      return item;
    });
    if (!items.length) {
      const empty = document.createElement('li');
      empty.className = 'small muted';
      empty.textContent = query ? '검색 결과가 없어요.' : '저장한 메모가 없어요.';
      items.push(empty);
    }
    list.replaceChildren(...items);
    get('pages').hidden = pages <= 1;
    get('page').textContent = `${page + 1} / ${pages}`;
    get('prev').disabled = page === 0;
    get('next').disabled = page + 1 === pages;
    controls();
  }
  const run = action => async () => {
    if (busy || !panel.isConnected) return;
    busy = true;
    controls();
    try { await action(); }
    catch (error) { status(error.message, error.name !== 'AbortError'); }
    finally { busy = false; controls(); }
  };
  async function refresh() {
    config ||= await libraryConfig();
    try { await libraryPermission(config); }
    catch {
      connected = false;
      status(config ? '연결된 보관 폴더에 접근할 수 있도록 권한을 허용하세요.' : '보관 폴더를 연결하면 마크다운 메모를 저장할 수 있어요.');
      return;
    }
    connected = true;
    get('location').textContent = config.name + '/notes';
    names = await listMarkdownNotes(config);
    drawList();
    status();
  }
  get('connect').onclick = run(async () => {
    if (config) await libraryPermission(config, true);
    else config = await connectLibrary();
    await refresh();
  });
  get('refresh').onclick = run(refresh);
  get('new').onclick = () => {
    if (!canLeave()) return;
    showDraft({ name: '', text: '' });
    drawList();
    status();
    title.focus();
  };
  list.onclick = event => {
    const button = event.target.closest('[data-file]');
    if (!button || !canLeave()) return;
    void run(async () => {
      showDraft(await readMarkdownNote(config, button.dataset.file));
      drawList();
      status();
    })();
  };
  search.oninput = () => { page = 0; drawList(); };
  get('prev').onclick = () => { page--; drawList(); };
  get('next').onclick = () => { page++; drawList(); };
  title.oninput = body.oninput = controls;
  get('form').onsubmit = event => {
    event.preventDefault();
    if (get('save').disabled) return;
    void run(async () => {
      const note = await saveMarkdownNote(config, { name: draft.name, version: draft.version, title: title.value, text: body.value });
      showDraft(note);
      await refresh();
      status(note.name + ' 저장 완료');
    })();
  };
  get('delete').onclick = run(async () => {
    const approved = await confirmDeletion({
      title: '마크다운 파일을 삭제할까요?',
      description: '보관 폴더에서 선택한 파일을 영구 삭제합니다.',
      items: [draft.name],
    });
    if (!approved) return;
    await deleteMarkdownNote(config, draft);
    const deleted = draft.name;
    showDraft(null);
    await refresh();
    status(deleted + ' 삭제 완료');
  });
  const ready = run(refresh)();
  return { ready, dirty, canLeave };
}
