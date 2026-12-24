import { localConfig, storeLocalConfig } from './local-backup.js';
import { noteName, folderKey, validateNoteFolder } from './closed-tab-note.js';
import { rpc, dateText } from './ui.js';

export async function mountClosedNote(content, sessionsAllowed) {
  const panel = document.createElement('section');
  panel.className = 'panel closed-note';
  panel.innerHTML = `<h2>닫은 탭 URL 메모 <span class="pill"></span></h2>
    <p>일반 창에서 닫은 웹 주소를 <strong>${noteName}</strong>에 한 줄씩 저장합니다.
    같은 주소는 한 번만 기록하며 시크릿 탭은 제외합니다.</p>
    <p class="small muted">검색어나 공유 토큰이 주소에 포함될 수 있습니다. 브라우저 기록을 지워도 이 텍스트 파일은 남습니다.</p>
    <label class="check" hidden><input id="closed-recent" type="checkbox"> 브라우저에 남아 있는 최근 25개 탭·창 기록도 추가</label>
    <div class="toolbar">
      <button id="closed-connect" type="button" class="primary">기록 폴더 선택 후 시작</button>
      <button id="closed-toggle" type="button" hidden></button>
      <button id="closed-retry" type="button" hidden>지금 저장</button>
    </div>
    <p id="closed-status" class="small muted" role="status"></p></section>`;
  content.prepend(panel);
  const get = name => panel.querySelector('#closed-' + name);
  const recent = get('recent'), status = get('status');
  let folder = await localConfig(folderKey);
  function draw(state) {
    panel.querySelector('.pill').textContent = state.enabled ? '기록 ON' : '기록 OFF';
    recent.parentElement.hidden = !sessionsAllowed || state.enabled;
    get('connect').textContent = folder ? '기록 폴더 다시 연결' : '기록 폴더 선택 후 시작';
    get('connect').classList.toggle('primary', !folder);
    get('toggle').hidden = !folder;
    get('toggle').textContent = state.enabled ? '기록 중지' : '자동 기록 시작';
    get('toggle').classList.toggle('primary', !state.enabled);
    get('retry').hidden = !state.enabled || !state.waiting;
    status.textContent = [
      folder ? folder.name + ' / ' + noteName : '텍스트 파일을 보관할 별도 폴더를 선택하세요.',
      state.waiting ? '저장 대기 ' + state.waiting + '개' : '',
      state.savedAt ? '마지막 확인 ' + dateText(state.savedAt) : '', state.problem
    ].filter(Boolean).join(' · ');
    get('toggle').onclick = () => perform(state.enabled ? 'pause' : 'enable');
  }
  async function perform(command) {
    for (const button of panel.querySelectorAll('button')) button.disabled = true;
    try {
      if (command === 'connect') {
        const handle = await window.showDirectoryPicker({id:'drawer-note',mode:'readwrite'});
        await validateNoteFolder(handle);
        await storeLocalConfig(folderKey, handle);
        folder = handle;
        command = 'enable';
      } else if (command !== 'pause') {
        if (await folder.requestPermission({mode:'readwrite'}) !== 'granted') throw new Error('기록 폴더 쓰기 권한이 필요합니다.');
      }
      draw(await rpc('closedNote',{command,includeRecent:!recent.parentElement.hidden && recent.checked}));
      recent.checked = false;
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = error.message;
    } finally {
      for (const button of panel.querySelectorAll('button')) button.disabled = false;
    }
  }
  get('connect').onclick = () => perform('connect');
  get('retry').onclick = () => perform('retry');
  panel.addEventListener('note-status', event => draw(event.detail));
  draw(await rpc('closedNote',{command:'status'}));
}
