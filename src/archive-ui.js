import { $, esc, rpc, sizeText } from './ui.js';
import { capturePage, ALL_SITE_ORIGINS, hostPattern, archiveName, createArchivePlan, prepareStyles, saveArchive } from './archive.js';
import { prepareImages, readPageImage } from './image-capture.js';
import { saveToLibrary, connectLibrary, libraryConfig, libraryPermission, libraryIndex } from './archive-library.js';
import { archiveOptions } from './core.js';
import { saveUsingRegularLibrary } from './archive-output.js';
import { requestRegularDrawer } from './private-drawer-bridge.js';

let screen;
export const archiveBusy = () => Boolean(screen?.controller);
export function disposeArchive() {
  if (!screen) return;
  screen.disposed = true;
  screen.controller?.abort();
}

export async function renderArchive(baseWindowId, tabId, autoAnalyze = false, autoStore = false, memoDraft = '') {
  disposeArchive();
  const state = { disposed: false, controller: null };
  screen = state;
  const allOrigins = [...ALL_SITE_ORIGINS];
  const [{ rows }, config, profile, broadAccess] = await Promise.all([
    rpc('tabs', { baseWindowId, all: true }), libraryConfig(), rpc('init'),
    chrome.permissions.contains({ origins: allOrigins }).catch(()=>false),
  ]);
  if (state.disposed) return;
  const { settings } = profile;
  let { archiveFolder, archiveReady } = profile;

  const content = $('#content');
  const unavailable = tabId != null && !rows.some(tab => tab.id === tabId);
  let folderConfig = config, plan = null, missing = [], step = 'choose', saveDirect = true, skipExtras = false;
  let allSites = broadAccess;
  const preferences = archiveOptions(settings.archiveOptions), savingOptions = new Set();
  content.innerHTML = `
    <section class="panel archive-capture">
      <div id="offline-source">
        <label for="offline-tab">저장할 웹페이지</label>
        <div class="archive-source-row">
          <select id="offline-tab" aria-describedby="offline-source-url">
            ${unavailable ? '<option value="" selected disabled>요청한 탭을 찾을 수 없어요</option>' : ''}
            ${rows.length ? rows.map(tab => `<option value="${tab.id}" ${tab.id === tabId ? 'selected' : ''}>${esc(tab.title)} — ${esc(tab.host)}</option>`).join('') : !unavailable ? '<option value="">열린 웹페이지가 없어요</option>' : ''}
          </select>
          <button id="offline-refresh" type="button" class="text-button">탭 목록 새로고침</button>
        </div>
        <p id="offline-source-url" class="small muted archive-source-url"></p>
      </div>
      <p id="offline-location" class="small muted"></p>
      <label class="archive-memo-label">페이지 메모 (선택)
        <textarea id="offline-memo" rows="4" maxlength="20000" spellcheck="false" placeholder="## 다시 볼 내용&#10;- [ ] 할 일" aria-describedby="offline-memo-help"></textarea>
      </label>
      <p id="offline-memo-help" class="small muted">메모는 Obsidian에서 열 수 있는 NOTE.md로 함께 저장돼요.</p>
      <div id="offline-preview" class="archive-capture-preview" hidden></div>
      <div id="offline-status" role="status" aria-live="polite"></div>
      <progress id="offline-progress" max="1" value="0" class="full" hidden aria-label="페이지 보관 진행률"></progress>
      <div id="offline-result"></div>
      <div class="archive-actions">
        <button id="offline-analyze" type="button" class="primary">선택한 페이지 저장</button>
        <button id="offline-folder" type="button" class="primary" hidden></button>
        <button id="offline-permit" type="button" hidden>모든 사이트 접근 허용</button>
        <button id="offline-save" type="button" hidden>폴더에 저장</button>
        <button id="offline-cancel" type="button" hidden>취소</button>
        <button id="offline-reset" type="button" class="text-button" hidden>다른 페이지 보관</button>
      </div>
      <details id="offline-options" class="archive-disclosure">
        <summary>저장할 파일과 미리보기 설정</summary>
        <div class="archive-disclosure-body">
          <label class="check"><input type="checkbox" id="offline-deferred" ${preferences.deferred ? 'checked' : ''}> 아래쪽의 지연 로딩 이미지도 불러오기</label>
          <label class="check"><input type="checkbox" id="offline-linked-media" ${preferences['linked-media'] ? 'checked' : ''}> 페이지에서 링크한 MP3·영상 파일도 포함</label>
          <label class="check"><input type="checkbox" id="offline-mhtml" ${preferences.mhtml ? 'checked' : ''}> 브라우저 형식 사본(MHTML)도 저장</label>
          <label class="check"><input type="checkbox" id="offline-review" ${preferences.review ? 'checked' : ''}> 보관 전에 저장 범위 확인</label>
          <p id="offline-options-status" class="small muted" role="status">변경하면 자동 저장돼요.</p>
          <button id="offline-zip" type="button" hidden>별도 ZIP 내보내기</button>
          <p class="small muted">일부 스트리밍과 로그인 기능은 보관 범위에서 제외됩니다.</p>
        </div>
      </details>
    </section>`;

  const panel = $('.archive-capture', content);
  const get = id => panel.querySelector('#offline-' + id);
  get('memo').value = memoDraft;
  const selectedTab = () => rows.find(tab => tab.id === Number(get('tab').value));
  const status = (message, tone = '') => {
    if (state.disposed) return;
    get('status').textContent = message;
    get('status').dataset.tone = tone;
  };
  const active = () => !state.disposed && panel.isConnected;
  const needsRegularAccess = () => step === 'folder' && !folderConfig && Boolean(archiveFolder);
  const update = () => {
    if (!active()) return;
    const busy = Boolean(state.controller);
    const tab = selectedTab();
    get('location').textContent = folderConfig ? `저장 위치 · ${folderConfig.name}` : archiveFolder
      ? `일반 창 저장 위치 · ${archiveFolder}${archiveReady ? ' · 자동 저장' : ' · 접근 허용 필요'}`
      : '저장을 시작하면 보관 폴더를 선택할 수 있어요.';
    get('source-url').textContent = tab?.url || '보관하려는 웹페이지를 연 뒤 탭을 선택하세요.';
    get('source').hidden = step === 'done';
    get('analyze').hidden = step !== 'choose';
    get('analyze').textContent = get('review').checked ? '파일 확인' : '선택한 페이지 저장';
    get('analyze').disabled = busy || savingOptions.size > 0 || !tab;
    get('folder').hidden = step !== 'folder';
    get('folder').textContent = needsRegularAccess() ? '일반 창에서 폴더 권한 확인' :
      folderConfig ? '폴더 접근 허용' : '보관 폴더 선택';
    get('permit').hidden = step !== 'extras' && (step !== 'choose' || allSites);
    get('save').hidden = !needsRegularAccess() && !['extras', 'review', 'retry'].includes(step);
    get('save').textContent = step === 'extras' ? '허용된 파일만 보관' : step === 'retry' || needsRegularAccess() ? '다시 보관' : '폴더에 저장';
    get('save').classList.toggle('primary', step !== 'extras' && !needsRegularAccess());
    get('cancel').hidden = !busy;
    get('reset').hidden = step === 'choose' || busy;
    get('reset').textContent = step === 'done' ? '다른 페이지 보관' : '다시 선택';
    get('zip').hidden = !plan;
    for (const id of ['tab','refresh','folder','permit','save','zip','memo','deferred','linked-media','mhtml','review']) get(id).disabled = busy || savingOptions.has(id);
    for (const id of ['save','folder','permit','zip']) get(id).disabled ||= savingOptions.size > 0;
  };
  const reset = (message = '') => {
    plan = null;
    missing = [];
    step = 'choose';
    skipExtras = false;
    get('preview').hidden = true;
    get('result').replaceChildren();
    get('progress').hidden = true;
    status(message);
    update();
  };
  const run = async (action, onError) => {
    if (state.controller || !active()) return false;
    const controller = new AbortController();
    state.controller = controller;
    update();
    try {
      await action(controller.signal);
      return !controller.signal.aborted && active();
    } catch (error) {
      if (active()) onError(error, controller.signal.aborted);
      return false;
    } finally {
      state.controller = null;
      update();
    }
  };
  const describe = () => {
    const counts = {};
    for (const asset of plan.assets) counts[asset.kind] = (counts[asset.kind] || 0) + 1;
    get('preview').hidden = false;
    get('preview').innerHTML = `
      <h2>${esc(plan.title || selectedTab()?.title || '보관할 페이지')}</h2>
      <p class="small muted">이미지 ${counts.image || 0}개 · 동영상·음성 ${(counts.audio || 0) + (counts.video || 0)}개 · 전체 파일 ${plan.assets.length}개</p>
      ${missing.length ? `<details class="archive-disclosure"><summary>접근이 필요한 사이트 ${missing.length}곳</summary><ul>${missing.map(origin => `<li>${esc(origin.replace(/\/\*$/, ''))}</li>`).join('')}</ul></details>` : ''}
      ${get('review').checked && plan.warnings.length ? `<details class="archive-disclosure"><summary>보관 범위 보기</summary><ul>${plan.warnings.map(warning => `<li>${esc(warning)}</li>`).join('')}</ul></details>` : ''}`;
  };
  const errorText = (error, cancelled) => cancelled || error.name === 'AbortError'
    ? status('보관을 취소했어요.')
    : status(error.message, 'error');

  const save = async (zipMode = false) => {
    if (!plan || state.controller || !active()) return;
    const nativeMhtml = get('mhtml').checked;
    const useRegularFolder = !zipMode && !folderConfig && archiveReady;
    await run(async signal => {
      let handle;
      if (zipMode) {
        if (!window.showSaveFilePicker) throw new Error('이 브라우저에서 ZIP 저장을 지원하지 않습니다.');
        handle = await window.showSaveFilePicker({ suggestedName: archiveName(plan.title), types: [{ description: '오프라인 페이지 ZIP', accept: { 'application/zip': ['.zip'] } }] });
      }
      signal.throwIfAborted();
      status('페이지와 파일을 보관하는 중…');
      const progress = get('progress');
      progress.hidden = false;
      progress.removeAttribute('value');
      let lastUpdate = 0;
      const options = { signal, nativeMhtml, memo: get('memo').value, onProgress: data => {
        if (!active() || performance.now() - lastUpdate < 180) return;
        lastUpdate = performance.now();
        progress.max = Math.max(1, data.total);
        progress.value = data.completed;
        status(`파일 ${data.completed} / ${data.total} · ${sizeText(data.bytes)} 보관 중…`);
      } };
      const result = zipMode ? await saveArchive(plan, handle, options) :
        useRegularFolder ? await saveUsingRegularLibrary(plan, options) : await saveToLibrary(plan, options);
      if (!active()) return;
      progress.hidden = true;
      step = 'done';
      get('preview').hidden = true;
      const incomplete = result.failed || result.excluded.length || result.mhtml?.status === 'failed' || result.warnings.some(warning => /제외|Shadow/.test(warning));
      const completion = zipMode ? 'ZIP 저장 완료' : '페이지 저장 완료';
      status(completion + (incomplete ? ' · 일부 콘텐츠 누락' : ''), incomplete ? 'partial' : 'success');
      get('result').innerHTML = `
        <h2>${esc(result.title || plan.title || '보관한 페이지')}</h2>
        <p class="small muted">${result.saved}개 파일 · ${sizeText(result.totalBytes)}${incomplete ? ' · 일부 콘텐츠는 보관하지 못했어요.' : ''}</p>
        ${zipMode ? '<p>압축을 푼 후 index.html을 여세요.</p>' : useRegularFolder
          ? '<button type="button" class="archive-open">일반 창에서 보관 페이지 열기</button>'
          : `<a class="archive-open" href="archive-viewer.html?id=${result.entry.id}" target="_blank" rel="noopener">보관 페이지 열기</a>`}
        ${result.transferError ? `<p class="small">PC 이전 자료 갱신 안내: ${esc(result.transferError)}</p>` : ''}
        <details class="archive-disclosure" id="offline-result-details">
          <summary>보관 상세 · 실패 ${result.failed}개 · 미디어 제외 ${result.excluded.length}개</summary>
          <ul class="archive-resource-list">
            ${result.resources.map(file => `<li><strong>${({saved:'저장됨', partial:'부분 저장'})[file.status] || '실패'}</strong> · ${esc(file.kind)} · ${sizeText(file.bytes)}<br><span>${esc(file.url)}</span>${file.reason ? `<br>${esc(file.reason)}` : ''}${file.recovery ? `<br>${esc(file.recovery)}` : ''}</li>`).join('')}
            ${result.excluded.map(file => `<li><strong>제외</strong> · ${esc(file.reason)}<br>${esc(file.url)}</li>`).join('')}
          </ul>
          ${result.mhtml?.status === 'failed' ? `<p>브라우저 형식 사본을 보관하지 못했습니다. ${esc(result.mhtml.reason)}</p>` : ''}
          ${result.warnings.map(warning => `<p class="small muted">${esc(warning)}</p>`).join('')}
        </details>`;
      if (useRegularFolder) {
        const open = get('result').querySelector('.archive-open');
        open.onclick = async () => {
          open.disabled = true;
          try { await requestRegularDrawer('openArchivedPage', { id: result.entry.id }); }
          catch (error) { errorText(error, false); }
          finally { open.disabled = false; }
        };
      }
    }, (error, cancelled) => {
      get('progress').hidden = true;
      if (!zipMode) step = 'retry';
      errorText(error, cancelled);
    });
  };

  const continueSave = async (allowPartial = false) => {
    if (!plan || state.controller || !active()) return;
    const currentPlan = plan;
    if (missing.length && !allowPartial) {
      step = 'extras';
      status('다른 사이트의 이미지나 미디어도 담으려면 접근을 허용하세요.');
      update();
      return;
    }
    if (!folderConfig && chrome.extension.inIncognitoContext) {
      const latest = await rpc('init').catch(() => null);
      if (!active() || plan !== currentPlan) return;
      if (latest) ({ archiveFolder, archiveReady } = latest);
    }
    try { if (folderConfig || !archiveReady) await libraryIndex(folderConfig); }
    catch (error) {
      if (!active() || plan !== currentPlan) return;
      const needsAccess = error.name === 'NotAllowedError' || error.message.includes('폴더 접근 허용이 필요');
      if (!needsAccess) folderConfig = null;
      step = 'folder';
      status(folderConfig ? '연결된 폴더에 다시 접근할 수 있도록 허용하세요.' : archiveFolder
        ? '일반 창의 URL 서랍에서 보관 폴더 접근을 허용하면 같은 폴더에 자동으로 저장됩니다. 이후 다시 시도하세요.'
        : '보관 위치를 선택하세요. 선택한 폴더 아래에 오프라인 페이지와 리소스가 저장됩니다.');
      update();
      return;
    }
    if (plan === currentPlan) await save();
  };
  const afterAnalysis = async () => {
    if (saveDirect) await continueSave();
    else {
      step = missing.length ? 'extras' : 'review';
      status(missing.length ? '추가 사이트 접근을 허용하면 그곳의 파일도 담을 수 있어요.' : '보관할 파일을 확인했어요.');
      update();
    }
  };
  const grantAllSites = async () => {
    try {
      allSites = await chrome.permissions.request({ origins: allOrigins });
      return allSites;
    } catch {
      throw new Error('브라우저의 확장 세부정보에서 URL 서랍의 사이트 액세스를 모든 사이트로 허용하세요.');
    }
  };
  const analyze = async (requestAccess, direct) => {
    const selected = selectedTab();
    if (!selected || state.controller || !active()) return;
    saveDirect = direct && !get('review').checked;
    reset();
    const analyzed = await run(async signal => {
      status('사이트 접근 권한을 확인하는 중…');
      const origins = [hostPattern(selected.url)];
      const already = await chrome.permissions.contains({ origins });
      const granted = already || (requestAccess && await grantAllSites());
      if (!granted) throw new Error(requestAccess ? '모든 사이트 접근을 허용하지 않았습니다.' : '사이트 접근 허용이 필요해요. 모든 사이트 접근 허용을 눌러주세요.');
      signal.throwIfAborted();
      status('페이지와 이미지를 확인하는 중…');
      const target = { tabId: selected.id };
      if (get('deferred').checked) await chrome.scripting.executeScript({ target, func: prepareImages, args: [selected.url] });
      signal.throwIfAborted();
      const [captured] = await chrome.scripting.executeScript({ target, func: capturePage });
      signal.throwIfAborted();
      if (!captured?.result) throw new Error('페이지 내용을 읽지 못했어요.');
      if (captured.result.url !== selected.url) throw new Error('보관할 탭의 주소가 변경됐어요. 탭 목록을 새로고침하세요.');
      const nextPlan = createArchivePlan({ ...captured.result, tabId: selected.id, includeLinkedMedia: get('linked-media').checked });
      nextPlan.readPageImage = async (url, allowNetwork) => {
        const [copy] = await chrome.scripting.executeScript({ target, func: readPageImage, args: [url, selected.url, allowNetwork] });
        return copy?.result?.url === selected.url ? copy.result : null;
      };
      missing = await prepareStyles(nextPlan, signal);
      signal.throwIfAborted();
      plan = nextPlan;
      describe();
    }, errorText);
    if (analyzed) await afterAnalysis();
  };

  get('analyze').onclick = event => analyze(event.isTrusted, true);
  get('permit').onclick = async () => {
    const resume = step === 'extras';
    const analyzed = await run(async signal => {
      if (!await grantAllSites()) throw new Error('모든 사이트 접근 권한을 허용하지 않았습니다.');
      if (!resume) { status('모든 사이트 접근을 허용했어요.', 'success'); return; }
      status('추가 파일을 확인하는 중…');
      missing = await prepareStyles(plan, signal);
      signal.throwIfAborted();
      describe();
    }, errorText);
    if (analyzed && resume) await afterAnalysis();
  };
  get('save').onclick = () => {
    if (step === 'extras') skipExtras = true;
    return continueSave(skipExtras);
  };
  get('folder').onclick = async () => {
    if (needsRegularAccess()) {
      await run(() => requestRegularDrawer('openArchivedPage', { folder: true }), errorText);
      return;
    }
    const picked = await run(async signal => {
      if (folderConfig) await libraryPermission(folderConfig, true);
      else folderConfig = await connectLibrary({ shared: Boolean(archiveFolder) });
      signal.throwIfAborted();
    }, (error, cancelled) => {
      if (error.name === 'NotFoundError') {
        folderConfig = null;
        status('연결한 폴더를 찾지 못했어요. 보관할 폴더를 다시 선택하세요.', 'error');
      } else errorText(error, cancelled);
    });
    if (picked) await continueSave(skipExtras);
  };
  get('zip').onclick = () => save(true);
  for (const id of Object.keys(preferences)) get(id).onchange = async event => {
    const input = event.currentTarget, value = input.checked, feedback = get('options-status');
    savingOptions.add(id);
    feedback.textContent = '설정 저장 중…';
    update();
    try {
      if (id === 'mhtml' && value && !await chrome.permissions.request({ permissions: ['pageCapture'] })) {
        throw new Error('브라우저 형식 사본을 저장할 권한을 허용하지 않았습니다.');
      }
      const saved = await rpc('settings', { archiveOptions: { [id]: value } });
      preferences[id] = saved.archiveOptions[id];
      if (active() && id !== 'mhtml') reset();
      feedback.textContent = '설정을 저장했어요.';
    } catch (error) {
      input.checked = preferences[id];
      feedback.textContent = error.message;
    } finally {
      savingOptions.delete(id);
      update();
    }
  };
  get('refresh').onclick = () => renderArchive(baseWindowId, selectedTab()?.id ?? tabId, false, false, get('memo').value)
    .catch(error => status(error.message, 'error'));
  get('reset').onclick = () => { if (step === 'done') get('memo').value = ''; reset(); get('tab').focus(); };
  get('cancel').onclick = () => { state.controller?.abort(); status('작업을 취소하는 중…'); };
  get('tab').onchange = () => reset();
  reset(unavailable ? '요청한 탭이 닫혔거나 지원하지 않는 페이지예요. 다른 탭을 선택하세요.' : '');
  if (autoAnalyze && selectedTab()) void analyze(false, autoStore);
}
