import {
  libraryConfig, connectLibrary, libraryPermission, libraryIndex, syncLibraryTransfer,
  inspectLibrary, previewLibraryTransfer, importLibraryTransfer, updateLibraryEntry, readLibraryNote, libraryPasswordInfo
} from './archive-library.js';
import { archiveMemoMarkdown, archiveName } from './archive.js';
import { esc, sizeText, dateText, pageJump, updatePageJump, editTitleDialog, download } from './ui.js';
import { confirmRemoval } from './confirm-delete.js';
import { editArchivePasswords } from './archive-password-ui.js';
import { requestRegularDrawer } from './private-drawer-bridge.js';

export async function mountArchiveLibrary(parent, { onImported = async () => {}, regularFolderName = '', regularReady = false } = {}) {
  const privateContext = Boolean(chrome.extension.inIncognitoContext);
  const section = document.createElement('section');
  section.className = 'panel archive-library';
  parent.prepend(section);
  section.innerHTML = `
    <div class="archive-library-heading">
      <h2 id="library-heading">페이지 파일</h2>
      <button type="button" id="library-passwords" disabled>전체 비밀번호 관리</button>
      <p id="library-count" class="small muted" aria-live="polite"></p>
    </div>
    <p id="library-location" class="small muted"></p>
    <p id="library-notice" hidden></p>
    <button type="button" id="library-regular" hidden>일반 창 보관함 열기</button>
    <details id="library-tools" class="archive-disclosure">
      <summary>${privateContext ? '보관 폴더 관리' : '저장 폴더 관리 · PC 이전'}</summary>
      <div class="archive-disclosure-body">
        <p id="library-folder-status" class="small muted"></p>
        <div class="archive-actions">
          <button type="button" id="library-connect">폴더 선택</button>
          <button type="button" id="library-private-connect" hidden>시크릿 전용 폴더 연결</button>
          <button type="button" id="library-permission" hidden>폴더 접근 허용</button>
          <button type="button" id="library-inspect">파일 검사</button>
        </div>
        <div id="library-transfer" class="archive-transfer" hidden>
          <div><h3>다른 PC로 보내기</h3><p class="small muted">사본을 만든 뒤 url-drawer-data 폴더를 통째로 복사하세요. 열린 탭은 먼저 탭 묶음으로 저장하세요.</p>
            <button type="button" id="library-prepare">PC 이전용 사본 만들기</button>
          </div>
          <div><h3>다른 PC에서 가져오기</h3><p class="small muted">복사한 폴더를 위에서 선택하세요. 페이지는 바로 열 수 있고 링크·메모·탭 묶음은 아래에서 가져옵니다.</p>
            <button type="button" id="library-preview">가져올 자료 확인</button>
            <div id="library-transfer-preview" class="small"></div>
            <div id="library-transfer-actions" hidden>
              <label class="check"><input type="checkbox" id="library-restore-settings"> 환경 설정도 적용</label>
              <button type="button" id="library-import" disabled>확인한 자료 가져오기</button>
            </div>
          </div>
        </div>
      </div>
    </details>
    <div id="library-filter" hidden>
      <input id="library-search" type="search" aria-label="보관한 페이지 검색" placeholder="페이지 제목, URL 또는 메모 검색">
      <button type="button" id="library-trash-toggle" aria-pressed="false">페이지 휴지통</button>
    </div>
    <div id="library-entries"></div>
    <div id="library-pagination" class="archive-pagination" hidden>
      <button type="button" id="library-previous">이전</button>
      <span id="library-page" class="sr-only" aria-live="polite"></span>${pageJump(0, 1)}
      <button type="button" id="library-next">다음</button>
    </div>
    <p id="library-status" role="status" aria-live="polite" class="small muted"></p>`;

  const get = name => section.querySelector('#library-' + name);
  const status = get('status');
  const pageSize = 25;
  let busy = false, transfer = null, index = null, config = null, folderProblem = '', needsPermission = false, page = 0, showTrash = false;
  let passwordIds = new Set();

  function drawEntries() {
    const all = index?.entries || [], trashCount = all.filter(entry => entry.deletedAt).length;
    const list = all.filter(entry => Boolean(entry.deletedAt) === showTrash);
    const query = get('search').value.toLocaleLowerCase().trim();
    const filtered = list.filter(entry => `${entry.title} ${entry.url} ${entry.memo || entry.note || ''}`.toLocaleLowerCase().includes(query));
    get('filter').hidden = !index;
    get('trash-toggle').setAttribute('aria-pressed', String(showTrash));
    get('heading').textContent = showTrash ? '페이지 휴지통' : '페이지 파일';
    get('trash-toggle').textContent = showTrash ? '페이지 목록으로' : `페이지 휴지통 (${trashCount.toLocaleString()})`;
    get('count').textContent = index ? `${query ? '검색 결과 ' + filtered.length.toLocaleString() + ' / ' : ''}${list.length.toLocaleString()}개 · ${sizeText(list.reduce((sum, entry) => sum + entry.bytes, 0))}` : '';
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, pages - 1);
    get('pagination').hidden = pages < 2;
    get('page').textContent = `${page + 1} / ${pages}`;
    updatePageJump(get('pagination').querySelector('[data-page-jump]'), page, pages);
    get('previous').disabled = page === 0;
    get('next').disabled = page >= pages - 1;
    const chunk = filtered.slice(page * pageSize, (page + 1) * pageSize);
    const container = get('entries');
    if (!chunk.length) {
      container.innerHTML = `<p class="archive-empty">${query && list.length ? '검색 결과가 없어요.' : showTrash ? '페이지 휴지통이 비어 있어요.' : index ? '아직 보관한 페이지가 없어요. 열린 탭에서 첫 페이지를 보관해 보세요.' : ''}</p>`;
      container.hidden = !index;
      return;
    }
    container.hidden = false;
    container.innerHTML = chunk.map(entry => {
      const partial = entry.failed || entry.excluded;
      return `<article class="archive-library-row">
        <div><strong>${esc(entry.title || entry.url)}</strong><p class="small muted">${esc(entry.url)}</p>
          ${(entry.memo || entry.note) ? `<p class="small archive-entry-note">${esc(entry.memo || entry.note)}</p>` : ''}
          ${passwordIds.has(entry.id) || entry.hasLegacyPassword ? '<p class="small muted">비밀번호 저장됨</p>' : ''}
          <span class="small muted">${dateText(entry.createdAt)} · ${sizeText(entry.bytes)}${partial ? ' <em class="archive-partial">일부 파일 미저장</em>' : ''}</span>
        </div>
        <div class="toolbar archive-entry-actions">
          ${showTrash ? `<button type="button" data-library-entry="restore" data-id="${entry.id}">복원</button>` :
            `<a class="archive-open" data-archive-open="${entry.id}" href="archive-viewer.html?id=${entry.id}" target="_blank" rel="noopener">저장본 열기 ↗</a>
            <button type="button" data-library-entry="edit" data-id="${entry.id}">제목·메모 수정</button>
            <button type="button" data-library-entry="password" data-id="${entry.id}">비밀번호</button>
            <button type="button" data-library-entry="trash" data-id="${entry.id}">휴지통으로</button>`}
        </div>
      </article>`;
    }).join('');
  }

  function updateControls() {
    get('connect').textContent = regularFolderName ? '일반 보관 폴더 연결' : config ? '다른 폴더 선택' : '보관 폴더 선택';
    get('private-connect').hidden = !privateContext || !regularFolderName;
    get('private-connect').disabled = busy;
    get('permission').hidden = !needsPermission;
    for (const name of ['prepare', 'inspect', 'preview']) get(name).disabled = busy || !index;
    get('connect').disabled = busy;
    get('permission').disabled = busy;
    get('import').disabled = busy || !transfer;
    get('transfer-actions').hidden = !transfer;
    get('inspect').hidden = !index;
    get('transfer').hidden = !index || privateContext;
    get('passwords').hidden = !index;
    get('passwords').disabled = busy || !index?.entries.some(entry=>!entry.deletedAt);
    get('notice').hidden = Boolean(index);
    get('notice').textContent = folderProblem || (regularReady
      ? '시크릿 창에서 보관한 페이지도 일반 창의 저장한 페이지 목록에 표시돼요.'
      : '저장한 페이지를 보려면 아래에서 보관 폴더를 선택하세요.');
    get('regular').hidden = !regularFolderName || Boolean(config);
    get('regular').disabled = busy;
    get('trash-toggle').disabled = busy;
    for (const button of get('entries').querySelectorAll('[data-library-entry]')) button.disabled = busy;
  }

  async function refresh() {
    config = await libraryConfig();
    get('folder-status').textContent = config ? '' : regularFolderName
      ? `일반 창 저장 위치 · ${regularFolderName}${regularReady ? ' · 자동 저장' : ' · 접근 허용 필요'}`
      : '처음 저장할 때는 선택한 폴더 안에 url-drawer-data 폴더를 만듭니다.';
    get('location').textContent = config ? `저장 위치 · ${config.name}` : '';
    index = null;
    folderProblem = '';
    needsPermission = false;
    if (config) {
      try { await libraryPermission(config); }
      catch { needsPermission = true; folderProblem = '연결한 폴더에 접근하려면 권한을 허용하세요.'; }
      if (!needsPermission) {
        try { index = await libraryIndex(config); }
        catch (error) { folderProblem = error.name === 'NotFoundError' ? '보관 폴더를 찾을 수 없어요. 폴더를 다시 선택하세요.' : error.message; }
      }
    }
    if (index?.transferSavedAt) get('folder-status').textContent = `PC 이전 자료 사본 · ${dateText(index.transferSavedAt)}`;
    passwordIds = new Set(index ? (await libraryPasswordInfo(config).catch(()=>({ids:[]}))).ids : []);
    get('folder-status').hidden = !get('folder-status').textContent;
    get('location').hidden = !config;
    updateControls();
    drawEntries();
  }

  const task = action => async () => {
    if (busy) return;
    busy = true;
    updateControls();
    try { await action(); }
    catch (error) { if (error.name !== 'AbortError') status.textContent = error.message; }
    finally { busy = false; if (section.isConnected) updateControls(); }
  };
  const connect = async shared => {
    await connectLibrary({shared});
    transfer = null;
    get('transfer-preview').textContent = '';
    page = 0;
    showTrash = false;
    await refresh();
    status.textContent = '폴더를 연결했습니다.';
  };
  const permit = task(async () => {
    try { await libraryPermission(config, true); }
    catch (error) {
      if (error.name !== 'NotFoundError') throw error;
      needsPermission = false;
      folderProblem = '폴더를 찾을 수 없어요. 보관 폴더를 다시 선택하세요.';
      status.textContent = folderProblem;
      return;
    }
    await refresh();
    status.textContent = '폴더 접근을 허용했어요.';
  });
  get('connect').onclick = task(()=>connect(Boolean(regularFolderName)));
  get('private-connect').onclick = task(()=>connect(false));
  get('regular').onclick = task(()=>requestRegularDrawer('openArchivedPage'));
  get('permission').onclick = permit;
  const showPasswords = async (id = '') => {
    if (await editArchivePasswords(config,index.entries,id)) status.textContent = '페이지 비밀번호를 변경했습니다.';
    await refresh();
  };
  get('passwords').onclick = task(()=>showPasswords());
  get('search').oninput = () => { page = 0; drawEntries(); };
  get('trash-toggle').onclick = () => { showTrash = !showTrash; page = 0; get('search').value = ''; drawEntries(); };
  get('entries').onclick = event => {
    const button = event.target.closest('button[data-library-entry]');
    if (!button) return;
    const entry = index?.entries.find(item => item.id === button.dataset.id);
    if (!entry) return;
    const update = changes => updateLibraryEntry(config, entry.id, entry.updatedAt || 0, changes);
    task(async () => {
      const action = button.dataset.libraryEntry;
      if (action === 'edit') {
        const note = await readLibraryNote(config, entry);
        if (note.memo.length > 20000) throw new Error('NOTE.md의 본문은 20,000자까지 확장에서 편집할 수 있습니다.');
        const saved = await editTitleDialog({
          heading: '보관본 수정', label: '제목', title: entry.title,
          memo: note.memo, commit: values => update({ ...values, expectedNote: note.raw }),
          exportMemo: ({ title, memo }) => download(archiveMemoMarkdown({ ...entry, title: title.trim() || entry.title, memo }),
            archiveName(title.trim() || entry.title).replace(/\.zip$/, '.md'), 'text/markdown;charset=utf-8'),
        });
        if (!saved) return;
        status.textContent = '제목과 NOTE.md 메모를 저장했습니다.';
      } else if (action === 'password') {
        return showPasswords(entry.id);
      } else {
        const trash = action === 'trash';
        if (trash && !await confirmRemoval({
          title: '보관본을 휴지통으로 이동', description: '페이지 휴지통에서 이 보관본을 복원할 수 있어요.',
          items: [entry.title || entry.url]
        })) return;
        await update({ trash });
        status.textContent = trash ? '보관본을 페이지 휴지통으로 옮겼습니다.' : '보관본을 복원했습니다.';
      }
      await refresh();
    })();
  };
  get('previous').onclick = () => { page--; drawEntries(); };
  get('next').onclick = () => { page++; drawEntries(); };
  get('pagination').querySelector('[data-page-jump]').onsubmit = event => {
    event.preventDefault();
    page = event.currentTarget.elements.page.valueAsNumber - 1;
    drawEntries();
  };
  get('tools').addEventListener('toggle', event => {
    if (event.target.open && !busy) refresh().catch(error => { status.textContent = error.message; });
    if (!event.target.open && section.isConnected) {
      const query = new URLSearchParams(location.search);
      if (query.get('panel') === 'folder') {
        query.delete('panel');
        history.replaceState(null, '', `?${query}`);
      }
    }
  });
  get('prepare').onclick = task(async () => {
    status.textContent = '옮길 페이지와 서랍 자료를 확인하는 중…';
    const checked = await inspectLibrary();
    if (checked.issues.length) throw new Error(checked.issues.slice(0, 5).join(' / '));
    const result = await syncLibraryTransfer();
    await refresh();
    status.textContent = `이동 준비 완료 · 페이지 ${result.archives}개, 서랍 항목 ${result.records}개. url-drawer-data 폴더를 복사하세요.`;
  });
  get('inspect').onclick = task(async () => {
    const result = await inspectLibrary(null, (done, total) => { status.textContent = `${done}/${total}개 보관본을 확인하는 중…`; });
    status.textContent = result.issues.length ? `확인할 파일: ${result.issues.slice(0, 10).join(' / ')}` : `${result.entries}개 보관본을 검사했어요. 누락되거나 손상된 파일이 없어요.`;
  });
  get('preview').onclick = task(async () => {
    transfer = null;
    get('transfer-preview').textContent = '';
    status.textContent = '가져올 자료를 확인하는 중…';
    const result = await previewLibraryTransfer();
    transfer = result;
    status.textContent = '';
    get('transfer-preview').textContent = `보관 페이지 ${result.archives}개 · 추가할 항목 ${result.preview.added}개 · 이미 있는 항목 ${result.preview.skipped}개`;
  });
  get('import').onclick = task(async () => {
    if (!transfer) return;
    const reviewed = transfer;
    transfer = null;
    const result = await importLibraryTransfer(reviewed, get('restore-settings').checked);
    get('transfer-preview').textContent = '';
    status.textContent = `서랍 자료 가져오기 완료 · ${result.added}개 추가 · ${result.skipped}개 유지`;
    await onImported();
  });
  await refresh();
  if (!index) get('tools').open = true;
  return section;
}
