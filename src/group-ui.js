import {parseUrls, appendGroupTabs, groupTabIndices, isLocalUrl, openingSettings} from './core.js';
import {$, esc, rpc, pagination, openTargetOptions} from './ui.js';
import {getLocale} from './i18n.js';
import {urlLink} from './url-links.js';

export function groupWorkspace(data,state){
  const selected=state.groupCatalogSelection||new Set();
  return `${state.groupDeleteUndo?`<div class="group-delete-notice" role="status"><span>${state.groupDeleteUndo.count}개 탭을 휴지통에 보관했습니다.</span><div class="toolbar"><button data-action="group-delete-undo">되돌리기</button><button class="icon-button" data-action="group-delete-undo-dismiss" aria-label="삭제 안내 닫기">×</button></div></div>`:''}<div class="detail-grid group-workspace"><section class="group-collection" aria-label="저장한 묶음 목록"><div class="group-collection-heading"><h2>저장한 묶음 <span>${data.count}</span></h2><button class="icon-button" data-action="refresh-list" aria-label="묶음 목록 새로고침" title="새로고침">↻</button></div><div class="list-toolbar"><input type="search" id="search" aria-label="제목·URL·메모·태그 검색" placeholder="묶음 검색…" value="${esc(state.q)}"></div><div class="group-collection-select">
    <label class="check"><input type="checkbox" id="group-catalog-all" aria-label="표시된 묶음 모두 선택">모두</label>
    <button type="button" data-action="group-select-mode" aria-pressed="${Boolean(state.groupSelectMode)}" class="text-button select-mode-btn${state.groupSelectMode?' active':''}" title="켜면 Ctrl 없이 묶음을 클릭할 때마다 여러 개 선택됩니다">☑ 다중 선택</button>
    <span id="group-catalog-count" role="status"></span>
    <button data-action="group-catalog-none" class="text-button group-clear-btn" hidden>해제</button>
  </div>
  <div class="group-selection-slot">
    <p class="group-collection-hint small muted">여백·경계면 드래그 또는 다중 선택으로 한 번에 정리</p>
    <div class="group-batch" hidden>
      <div class="group-batch-main">
        <button data-action="group-catalog-open">열기</button>
        <button data-action="group-catalog-folder">폴더</button>
        <button class="group-merge-btn" data-action="group-catalog-merge" title="묶음을 2개 이상 선택해 합치기">합치기</button>
        <button data-action="group-catalog-trash" class="danger" title="선택한 묶음들을 휴지통으로 이동">휴지통</button>
      </div>
      <div class="group-batch-order">
        <span class="group-order-label">순서 이동</span>
        <div class="seg-order-group" role="group" aria-label="선택한 묶음 순서 이동">
          <button type="button" data-action="group-catalog-move-top" title="선택한 묶음들을 맨 위로 이동" aria-label="맨 위로 이동">⇈</button>
          <button type="button" data-action="group-catalog-move-up" title="선택한 묶음들을 한 칸 위로 이동" aria-label="한 칸 위로 이동">↑</button>
          <button type="button" data-action="group-catalog-move-down" title="선택한 묶음들을 한 칸 아래로 이동" aria-label="한 칸 아래로 이동">↓</button>
          <button type="button" data-action="group-catalog-move-bottom" title="선택한 묶음들을 맨 아래로 이동" aria-label="맨 아래로 이동">⇊</button>
        </div>
      </div>
    </div>
  </div>
  <label class="check group-skip-list"><input type="checkbox" id="group-skip-list" ${state.groupSkip?'checked':''}>이미 열린 탭 제외</label>
  <div class="result-count sr-only">${data.count}개 항목</div>${data.rows.length?`<div class="list group-collection-list">${data.rows.map(r=>`<article class="record-row group-collection-row ${state.editor?.id===r.id?'selected':''}${state.groupSelectMode?' select-mode-on':''}" data-record="${esc(r.id)}" role="group" aria-label="${esc(r.title)}"><div class="group-collection-title"><button type="button" class="group-collection-grip" data-action="group-collection-menu" data-group-collection-grip draggable="${!state.q.trim() && data.count > 1}" aria-haspopup="menu" aria-label="${esc(r.title)} 묶음 이동 메뉴" title="클릭하여 이동 메뉴 열기 · 끌어서 순서 이동 또는 사이드바 폴더·휴지통 드롭">⋮⋮</button><input type="checkbox" data-group-catalog-select="${esc(r.id)}" aria-label="${esc(r.title)} 묶음 선택" ${selected.has(r.id)?'checked':''}><button type="button" class="group-inspect" aria-label="${esc(r.title)} 묶음 보기"><span class="record-title">${esc(r.title)}</span><span class="record-sub">${r.tabCount}개 탭 · ${new Date(r.updatedAt).toLocaleDateString(getLocale(),{month:'short',day:'numeric'})}</span></button></div><div class="group-row-shortcuts"><button data-action="group-quick-open" data-id="${esc(r.id)}" aria-label="${esc(r.title)} 바로 열기">묶음 열기 ↗</button><button data-action="group-append" data-id="${esc(r.id)}" aria-label="${esc(r.title)}에 URL 이어서 추가">＋ URL 추가</button></div></article>`).join('')}</div>`:`<div class="empty"><h2>${state.q?'찾는 묶음이 없어요.':'첫 작업을 저장해보세요.'}</h2><p>${state.q?'다른 이름이나 주소로 검색해보세요.':'상단의 현재 창 탭 묶음 저장을 누르면 이곳에 보관됩니다.'}</p></div>`}${pagination(state.page, data.count, 'page-prev', 'page-next')}</section><aside id="editor" class="editor group-detail" aria-label="선택한 묶음"></aside></div>`;
}

export function groupEditor(record,state){
  return `<header class="group-detail-heading"><form id="editor-form"><label class="group-name-label"><span class="sr-only">묶음 이름</span><input name="title" maxlength="200" value="${esc(record.title)}" required aria-label="묶음 이름"></label><div class="group-detail-meta"><span class="group-count-pill">${record.tabs.length}개 탭</span><span id="save-status" aria-live="polite">변경은 자동 저장됩니다.</span><button type="button" id="editor-reload" data-action="editor-reload" hidden>최신 저장 내용 불러오기</button></div><details class="group-main-note"><summary><strong>묶음 메모</strong><span data-group-memo-preview></span></summary><label><span class="sr-only">묶음 메모</span><textarea name="note" maxlength="10000" placeholder="다음에 할 일이나 기억할 내용을 적으세요.">${esc(record.note)}</textarea></label><button type="submit" class="text-button">메모 저장</button></details></form><button class="icon-button group-close-btn" data-action="close-editor" aria-label="상세 닫기" title="닫기">×</button></header>${groupTools(record,state)}`;
}

export function groupToolsSummary(tabs) {
  const sites = new Set(tabs.map(tab => { try { return new URL(tab.url).host; } catch { return ''; } }).filter(Boolean)).size;
  const duplicates = tabs.length - new Set(tabs.map(tab => tab.url)).size;
  return `${tabs.length}개 탭 · ${sites}개 사이트 · 메모 <span id="group-note-count">${tabs.filter(tab=>tab.note).length}</span>개 · 같은 주소 ${duplicates}개`;
}

function groupFilterMeta(record, state) {
  const query = (state.groupQuery || '').trim().toLocaleLowerCase();
  const scope = state.groupScope === 'local' || state.groupScope === 'web' ? state.groupScope : '';
  const filtered = groupTabIndices(record.tabs, query, scope);
  const shown = Math.min(filtered.length, state.groupShown || 50);
  const localCount = record.tabs.filter(tab => isLocalUrl(tab.url)).length;
  const webCount = record.tabs.length - localCount;
  const scopeLabel = scope === 'local' ? '로컬 ' : scope === 'web' ? '웹 ' : '';
  const countText = query
    ? `검색 ${filtered.length}개 · ${shown}개 표시`
    : (shown < filtered.length ? `${scopeLabel}${filtered.length}개 중 ${shown}개` : `${scopeLabel}${filtered.length}개`);
  return { query, scope, filtered, shown, localCount, webCount, countText };
}

export function groupTools(record, state) {
  const defaultTarget = openingSettings(state.init.settings).openTarget;
  const meta = groupFilterMeta(record, state);
  return `<div class="group-primary-actions" aria-label="묶음 주요 작업">
      <button type="button" data-action="editor-open" data-group-open-action class="primary">${state.groupSelection.size ? `선택한 탭 <span data-group-selected>${state.groupSelection.size}</span>개 열기 ↗` : `전체 ${record.tabs.length}개 열기 ↗`}</button>
      <button type="button" data-action="group-open-window" data-group-open-action>${state.groupSelection.size ? `선택 ${state.groupSelection.size}개 새 창 열기` : '새 창에서 열기'}</button>
      <button type="button" data-action="group-copy-all" ${record.deletedAt?'disabled':''}>전체 URL 복사</button>
      <button type="button" data-action="group-append" ${record.deletedAt?'disabled':''}>＋ URL 추가</button>
      <button type="button" data-action="group-folder" ${record.deletedAt?'disabled':''}>폴더 이동</button>
      <button type="button" data-action="group-tools-toggle" class="group-more-button" aria-label="묶음 도구" aria-expanded="false" aria-controls="group-tools" popovertarget="group-tools" title="묶음 정렬·설정·도구">⋯</button>
    </div>
    <section id="group-tools" class="group-tools-panel" popover="auto" aria-labelledby="group-tools-title">
      <div class="group-tools-heading">
        <div><h3 id="group-tools-title">묶음 도구</h3><p class="small muted" id="group-tools-summary">${groupToolsSummary(record.tabs)}</p></div>
        <button type="button" class="icon-button" data-action="group-tools-toggle" aria-label="묶음 도구 닫기">×</button>
      </div>
      <div class="group-tool-sections">
        <section class="group-tool-section">
          <h4>열기 설정</h4>
          <label>탭 열기 위치<select id="group-open-target">${openTargetOptions(state.groupTarget || '', defaultTarget)}</select></label>
          <label class="check"><input type="checkbox" id="group-skip-existing" ${state.groupSkip?'checked':''}>이미 열린 주소 건너뛰기</label>
          <button type="button" data-action="group-open-all" ${record.deletedAt?'disabled':''}>전체 ${record.tabs.length}개 열기</button>
        </section>
        <section class="group-tool-section">
          <h4>탭 정리</h4>
          <div class="group-order-tools">
            <label>탭 순서<select id="group-sort-mode">
              <option value="title">제목순</option><option value="site">사이트순</option><option value="url">주소순</option><option value="reverse">순서 뒤집기</option>
            </select></label>
            <button type="button" data-action="group-sort" ${state.groupQuery||record.deletedAt?'disabled':''}>정렬</button>
          </div>
          <label class="check"><input type="checkbox" id="group-full-urls" ${state.groupFullUrls?'checked':''}>긴 주소 전체 펼치기</label>
        </section>
      </div>
      <section class="group-tool-section">
        <h4>복사와 저장</h4>
        <div class="toolbar">
          <button data-action="group-copy" data-group-selection-required>선택 URL 복사</button>
          <button data-action="group-to-links" data-group-selection-required>선택 탭을 일반 링크로 저장</button>
          <button type="button" data-action="group-append-current" data-id="${esc(record.id)}" ${record.deletedAt?'disabled':''}>현재 창의 탭 추가…</button>
        </div>
      </section>
      ${record.deletedAt?'':'<button data-action="group-delete-entire" class="danger">묶음 전체를 휴지통으로 이동</button>'}
    </section>
    <div class="group-tabs-header">
      <div class="group-select-actions">
        <label class="check group-master-check"><input type="checkbox" id="group-select-all-toggle" aria-label="묶음의 모든 탭 선택"><span class="sr-only">모든 탭 선택</span></label>
        <button type="button" data-action="group-select-all" class="text-button">모두 선택</button>
        <button type="button" data-action="group-select-none" class="text-button">해제</button>
        <span class="toolbar-sep" aria-hidden="true"></span>
        <div class="seg-order-group" role="group" aria-label="선택한 탭 순서 이동">
          <button type="button" data-action="group-selection-top" data-group-selection-required title="선택한 탭을 맨 위로 이동" aria-label="맨 위로 이동">⇈</button>
          <button type="button" data-action="group-selection-up" data-group-selection-required title="선택한 탭을 한 칸 위로 이동" aria-label="한 칸 위로 이동">↑</button>
          <button type="button" data-action="group-selection-down" data-group-selection-required title="선택한 탭을 한 칸 아래로 이동" aria-label="한 칸 아래로 이동">↓</button>
          <button type="button" data-action="group-selection-bottom" data-group-selection-required title="선택한 탭을 맨 아래로 이동" aria-label="맨 아래로 이동">⇊</button>
        </div>
        <span class="toolbar-sep" aria-hidden="true"></span>
        <button type="button" data-action="group-transfer" class="text-button" data-group-selection-required>이동·복사</button>
        <button type="button" data-action="group-duplicates" class="text-button">중복 찾기</button>
        <button type="button" data-action="group-order-undo" class="text-button" ${state.groupUndo?'':'hidden disabled'}>되돌리기</button>
        <span class="toolbar-sep" aria-hidden="true"></span>
        <button type="button" data-action="group-delete-selected" id="group-delete-selection" class="text-button danger" data-group-selection-required>선택 삭제</button>
        <span id="group-selection-count" class="${state.groupSelection.size?'has-selection':''}">${state.groupSelection.size}개 선택</span>
      </div>
      <div class="group-filter-bar">
        <label class="group-search-label"><span class="sr-only">묶음 안에서 찾기</span><input type="search" id="group-search" maxlength="256" placeholder="이 묶음에서 검색…" value="${esc(state.groupQuery||'')}"></label>
        <div class="group-scope" role="group" aria-label="주소 종류">
          <button type="button" data-action="group-scope" data-scope="" aria-pressed="${!meta.scope}">전체 ${record.tabs.length}</button>
          <button type="button" data-action="group-scope" data-scope="web" aria-pressed="${meta.scope==='web'}">웹 ${meta.webCount}</button>
          <button type="button" data-action="group-scope" data-scope="local" aria-pressed="${meta.scope==='local'}">로컬 ${meta.localCount}</button>
        </div>
        <span class="group-list-count" aria-live="polite">${meta.countText}</span>
      </div>
      <p id="group-selection-scope" class="group-selection-scope" hidden></p>
    </div>
    <div id="group-list-content">${groupTabList(record,state)}</div>`;
}

function hostLabel(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'file:') return '로컬 파일';
    const host = parsed.host || '주소';
    return isLocalUrl(url) ? `${host} · 로컬` : host;
  } catch { return '주소'; }
}

export function groupTabList(record,state) {
  const query=(state.groupQuery||'').trim().toLocaleLowerCase();
  const scope=state.groupScope==='local'||state.groupScope==='web'?state.groupScope:'';
  const filtered=groupTabIndices(record.tabs,query,scope).map(index=>({tab:record.tabs[index],index}));
  const shown=filtered.slice(0,state.groupShown||50);
  const canDrag=!state.groupQuery&&!scope&&!record.deletedAt;
  return `<div class="group-drag-surface"><div class="group-drag-edge" data-group-edge="top">⇈ 맨 위에 놓기</div><p id="group-drag-status" class="sr-only" aria-live="polite"></p><div id="group-tabs" class="${state.groupFullUrls?'full-urls':''}">${shown.map(({tab:t,index:i})=>`<article class="group-tab-card ${state.groupSelection.has(i)?'group-tab-checked':''}" data-group-row="${i}"><div class="group-tab-heading"><button type="button" class="group-drag-handle" draggable="${canDrag}" data-group-drag="${i}" data-action="group-handle-menu" data-index="${i}" aria-haspopup="menu" aria-label="${esc(t.title)} 메뉴 열기 · 끌어서 순서 이동" title="클릭: 탭 메뉴 · 끌기: 순서 이동">⋮⋮</button><input type="checkbox" data-group-index="${i}" aria-label="${esc(t.title)} 선택" ${state.groupSelection.has(i)?'checked':''}><span class="group-tab-number">${i+1}</span><div class="record-text"><div class="group-tab-title-line"><span class="record-title" title="${esc(t.title)}">${esc(t.title)}</span><span class="group-open-flag" ${state.openUrls?.has(t.url)?'':'hidden'}>열려 있음</span></div><div class="group-tab-subline"><span class="group-tab-host">${esc(hostLabel(t.url))}${t.pinned?' · 고정':''}</span><div class="group-tab-url">${urlLink(t.url)}</div></div><details class="group-tab-note ${t.note?'has-note':''}"><summary><span>${t.note?'메모':'탭 메모 추가'}</span>${t.note?`<span class="group-note-preview">${esc(t.note.slice(0,120))}</span>`:''}</summary><label>이 탭의 메모<textarea class="tab-note" data-note-index="${i}" maxlength="10000" placeholder="이 탭에서 기억할 내용을 적으세요." aria-label="${esc(t.title)} 탭 메모">${esc(t.note)}</textarea></label></details></div><button type="button" class="group-tab-open" data-action="group-single-open" data-index="${i}" aria-label="${esc(t.title)} 새 탭으로 열기">열기</button><button type="button" class="group-tab-menu" data-action="group-tab-menu" data-index="${i}" aria-label="${esc(t.title)} 탭 메뉴" title="이 탭의 이동·삭제">⋯</button></div></article>`).join('')||'<p class="group-no-results">일치하는 탭이 없습니다. 다른 검색어를 입력하세요.</p>'}</div><div class="group-drag-edge" data-group-edge="bottom">⇊ 맨 아래에 놓기 · 전체 ${record.tabs.length}개 기준</div></div>${filtered.length>shown.length?'<button data-action="group-more" class="full group-more-btn">다음 50개 탭 더 보기</button>':''}`;
}

export function updateGroupSelection(state) {
  const tabs = state.editor?.tabs || [];
  const visible=groupTabIndices(tabs,state.groupQuery,state.groupScope),count=visible.filter(i=>state.groupSelection.has(i)).length,hidden=state.groupSelection.size-count;
  const master=$('#group-select-all-toggle');if(master){master.checked=count>0&&count===visible.length;master.indeterminate=count>0&&count<visible.length;master.disabled=!visible.length||!!state.editor?.deletedAt;}
  document.querySelectorAll('[data-action=group-select-all]').forEach(button=>{button.disabled=!visible.length||!!state.editor?.deletedAt;button.textContent=state.groupQuery||state.groupScope?'결과 모두 선택':'모두 선택';});
  const orderLocked=!!state.groupQuery||!!state.groupScope||!!state.editor?.deletedAt;
  document.querySelectorAll('[data-action=group-selection-top],[data-action=group-selection-up],[data-action=group-selection-down],[data-action=group-selection-bottom]').forEach(button=>{button.disabled=count===0||orderLocked;});
  const undo=$('[data-action=group-order-undo]');if(undo)undo.hidden=!state.groupUndo && !(state.groupPast?.length);
  const place=state.groupScope==='local'?'로컬':state.groupScope==='web'?'웹':'';
  const badge=$('#group-selection-count');
  if(badge){
    badge.textContent=`${[state.groupQuery?'검색':'',place].filter(Boolean).join(' · ')}${state.groupQuery||place?' · ':''}${count}개 선택`;
    badge.classList.toggle('has-selection', count > 0);
  }
  if (state.editor?.type === 'group') {
    const meta = groupFilterMeta(state.editor, state);
    const listCount = $('.group-list-count');
    if (listCount) listCount.textContent = meta.countText;
    const scopeAll = $('.group-scope [data-scope=""]');
    const scopeWeb = $('.group-scope [data-scope="web"]');
    const scopeLocal = $('.group-scope [data-scope="local"]');
    if (scopeAll) { scopeAll.textContent = `전체 ${tabs.length}`; scopeAll.setAttribute('aria-pressed', String(!meta.scope)); }
    if (scopeWeb) { scopeWeb.textContent = `웹 ${meta.webCount}`; scopeWeb.setAttribute('aria-pressed', String(meta.scope === 'web')); }
    if (scopeLocal) { scopeLocal.textContent = `로컬 ${meta.localCount}`; scopeLocal.setAttribute('aria-pressed', String(meta.scope === 'local')); }
  }
  const scope=$('#group-selection-scope');if(scope){const narrowed=!!state.groupQuery||!!place;scope.hidden=!narrowed;const outside=state.groupQuery?'검색 밖의 선택':'범위 밖의 선택';scope.textContent=`${[place,state.groupQuery?'검색':''].filter(Boolean).join(' · ')} 결과 ${visible.length}개 안에서만 작업합니다.${hidden?` ${outside} ${hidden}개는 열기·복사·삭제에서 제외됩니다.`:''}`; }
  document.querySelectorAll('[data-group-selected]').forEach(el=>{el.textContent=count;});
  const openBtn=$('[data-action=editor-open]');
  if(openBtn){
    openBtn.disabled=!visible.length||!!state.editor?.deletedAt;
    openBtn.textContent=count?`선택한 탭 ${count}개 열기 ↗`:`전체 ${visible.length}개 열기 ↗`;
  }
  const openWinBtn=$('[data-action=group-open-window]');
  if(openWinBtn){
    openWinBtn.disabled=!visible.length||!!state.editor?.deletedAt;
    openWinBtn.textContent=count?`선택 ${count}개 새 창 열기`:'새 창에서 열기';
  }
  document.querySelectorAll('[data-group-index]').forEach(el=>{
    const checked=state.groupSelection.has(Number(el.dataset.groupIndex));
    el.checked=checked;
    el.closest('.group-tab-card')?.classList.toggle('group-tab-checked',checked);
  });
  document.querySelectorAll('[data-group-selection-required]').forEach(button=>{
    const move=['group-selection-top','group-selection-up','group-selection-down','group-selection-bottom'].includes(button.dataset.action);
    button.disabled=count===0||!!state.editor?.deletedAt||(move&&orderLocked);
  });
}

// Owns only dialog listeners. Closing releases its preview and cancels late query results.
export function chooseGroupAddition(record,baseWindowId,{create=false,commit}={}) {
  if(document.querySelector('.group-add-dialog'))return Promise.resolve(null);
  const dialog=document.createElement('dialog');dialog.className='group-add-dialog';
  dialog.innerHTML=`<form><h2>${create?'새 탭 묶음 만들기':'이 묶음에 탭 이어서 추가'}</h2><p>${create?'여러 URL을 한 번에 붙여넣고, 이름을 붙여 저장하세요.':`<strong>${esc(record.title)}</strong> · 기존 ${record.tabs.length}개 탭과 메모 뒤에 추가합니다.`}</p>${create?'<label>묶음 이름<input id="group-add-title" maxlength="200" required placeholder="예: 공부할 자료, 다음에 볼 강의"></label>':''}<div class="group-add-source-tabs" role="group" aria-label="저장할 탭 가져오기"><button type="button" data-group-source="paste" aria-pressed="true">URL 붙여넣기</button><button type="button" data-group-source="current" aria-pressed="false">현재 창 탭</button><button type="button" data-group-source="all" aria-pressed="false">전체 창 탭</button></div><label hidden>추가 방식<select id="group-add-source"><option value="paste">URL 여러 개 붙여넣기</option><option value="current">현재 창의 열린 탭 가져오기</option><option value="all">전체 창의 열린 탭 가져오기</option></select></label><label id="group-add-paste-label">URL 한꺼번에 붙여넣기<textarea id="group-add-paste" rows="7" spellcheck="false" placeholder="https://example.com/course&#10;https://example.com/reference&#10;https://example.com/project&#10;&#10;여러 줄을 그대로 붙여넣으세요."></textarea><span class="small muted">줄바꿈 · 공백으로 구분 · 한 묶음 최대 1,000개 · 원래 탭은 닫지 않습니다.</span></label><label class="check"><input id="group-add-dedupe" type="checkbox" checked>이미 있는 주소와 입력 중복 건너뛰기</label><p id="group-add-count" role="status">주소를 붙여넣으세요.</p><div id="group-add-invalid"></div><details class="group-preview-details"><summary>저장할 목록 미리보기</summary><div id="group-add-preview"></div></details><p class="error-text" id="group-add-error" role="alert"></p><div class="toolbar"><button type="button" id="group-add-cancel">취소</button><button type="submit" class="primary" id="group-add-submit" disabled>${create?'새 묶음 저장':'이 묶음에 추가'}</button></div></form>`;
  document.body.append(dialog);
  return new Promise(resolve=>{
    let tabs=[],sequence=0,closed=false,busy=false;
    const source=$('#group-add-source',dialog),paste=$('#group-add-paste',dialog),dedupe=$('#group-add-dedupe',dialog),submit=$('#group-add-submit',dialog),error=$('#group-add-error',dialog);
    const finish=value=>{if(closed)return;closed=true;sequence++;tabs=[];dialog.close();dialog.remove();window.removeEventListener('pagehide',dispose);resolve(value);};
    const dispose=()=>finish(null);
    const refresh=async()=>{
      const ticket=++sequence;tabs=[];submit.disabled=true;error.textContent='';
      $('#group-add-paste-label',dialog).hidden=source.value!=='paste';
      dialog.querySelectorAll('[data-group-source]').forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.groupSource===source.value)));
      $('#group-add-count',dialog).textContent='탭 확인 중…';$('#group-add-preview',dialog).replaceChildren();$('#group-add-invalid',dialog).replaceChildren();
      try{
        let incoming,excluded=0;
        if(source.value==='paste') {const parsed=parseUrls(paste.value,false);incoming=parsed.valid;excluded=parsed.invalid.length;$('#group-add-invalid',dialog).innerHTML=excluded?`<details><summary>제외할 주소 ${excluded}개 확인</summary><ul>${parsed.invalid.slice(0,20).map(item=>`<li>${esc(item.input)} — ${esc(item.reason)}</li>`).join('')}</ul></details>`:'';}
        else {const result=await rpc('tabs',{baseWindowId,all:source.value==='all'});incoming=result.rows;excluded=result.excluded.length;const windows=[...new Set(incoming.map(t=>t.windowId))];incoming=incoming.map(t=>({...t,windowOrder:windows.indexOf(t.windowId)}));}
        if(closed||ticket!==sequence)return;
        if(!incoming.length){$('#group-add-count',dialog).textContent=`추가할 HTTP(S) 주소가 없습니다.${excluded?` 제외 ${excluded}개`:''}`;return;}
        const result=appendGroupTabs(record.tabs,incoming,dedupe.checked);
        tabs=incoming;
        $('#group-add-count',dialog).textContent=`추가 ${result.added}개 · 중복 제외 ${result.skipped}개${excluded?` · 지원하지 않는 주소 ${excluded}개 제외`:''} → 저장 후 ${result.tabs.length}개`;
        $('#group-add-preview',dialog).innerHTML=`<ol>${result.tabs.slice(record.tabs.length,record.tabs.length+50).map(t=>`<li><strong>${esc(t.title)}</strong><span>${esc(t.url)}</span></li>`).join('')}</ol>${result.added>50?`<p class="small muted">미리보기는 처음 50개이며, ${result.added}개 모두 추가됩니다.</p>`:''}`;
        submit.disabled=result.added===0;
      }catch(err){if(!closed&&ticket===sequence){tabs=[];error.textContent=err.message;$('#group-add-count',dialog).textContent='입력 내용을 확인하세요.';}}
    };
    dialog.addEventListener('click',event=>{const button=event.target.closest('[data-group-source]');if(!button||busy)return;source.value=button.dataset.groupSource;refresh();});
    dialog.addEventListener('change',event=>{if(event.target===source||event.target===dedupe)refresh();});
    paste.addEventListener('input',refresh);
    $('#group-add-cancel',dialog).addEventListener('click',()=>{if(!busy)finish(null);});
    dialog.addEventListener('cancel',event=>{event.preventDefault();if(!busy)finish(null);});
    dialog.querySelector('form').addEventListener('submit',async event=>{
      event.preventDefault();if(busy||submit.disabled||!tabs.length)return;
      const value={tabs:create?appendGroupTabs([],tabs,dedupe.checked).tabs:[...tabs],dedupe:dedupe.checked,...(create?{title:$('#group-add-title',dialog).value.trim()||'새 탭 묶음'}:{})};
      if(!commit)return finish(value);
      busy=true;const controls=[...dialog.querySelectorAll('input,textarea,select,button')];controls.forEach(el=>{el.disabled=true;});
      const label=submit.textContent;submit.textContent='저장 중…';
      try{const result=await commit(value);finish(result);}
      catch(err){if(!closed){error.textContent=err.message;controls.forEach(el=>{el.disabled=false;});submit.textContent=label;}}
      finally{busy=false;}
    });
    window.addEventListener('pagehide',dispose,{once:true});
    dialog.showModal();refresh();(create?$('#group-add-title',dialog):paste).focus();
  });
}
