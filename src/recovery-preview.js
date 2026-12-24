import {esc, rpc, dateText, toast, copyToClipboard} from './ui.js';
import {urlLink} from './url-links.js';

const pageSize = 40;

export function recoveryCard(record, index, offeredId) {
  const id = esc(record.id);
  const type = record.type === 'recovery.manual' ? '종료 전 저장 · 검증됨'
    : record.type === 'recovery.closed' ? '닫힌 창 보조본' : '자동 복구본';
  return `<article class="snapshot">
    <div class="recovery-card">
      <button type="button" class="snapshot-toggle" aria-expanded="false" aria-controls="snapshot-${index}" data-id="${id}">
        <span class="snapshot-meta"><span class="pill">${type}${offeredId===record.id?' · 이전 작업':''}</span>
          <strong>${esc(record.title)}</strong>
          <span class="small muted">탭 ${record.tabCount}개 · 창 ${record.windows}개 · ${dateText(record.createdAt)}</span>
        </span><span class="snapshot-label">URL 보기 ▾</span>
      </button>
      <div class="toolbar">
        <button data-action="recovery-open" data-id="${id}">전체 복원</button>
        <button data-action="recovery-save" data-id="${id}">묶음으로 저장</button>
        <button data-action="recovery-export" data-id="${id}">JSON 백업</button>
        <button class="danger" data-action="recovery-delete" data-id="${id}">삭제</button>
      </div>
    </div>
    <section id="snapshot-${index}" aria-label="복구본 URL 목록" hidden></section>
  </article>`;
}

export function installRecoveryPreview(list, beginOpen) {
  if (!list) return;
  let current;
  list.addEventListener('click', async event=>{
    const button = event.target.closest('.snapshot-toggle');
    if (!button) return;
    const previous = current;
    if (previous) {
      previous.button.setAttribute('aria-expanded','false');
      previous.button.querySelector('.snapshot-label').textContent='URL 보기 ▾';
      previous.panel.hidden=true;
      previous.panel.replaceChildren();
      current=null;
      if (previous.button===button) return;
    }
    const panel=button.closest('.snapshot').querySelector('section');
    const request=current={button,panel};
    button.setAttribute('aria-expanded','true');
    button.querySelector('.snapshot-label').textContent='접기 ▴';
    panel.hidden=false;
    panel.textContent='탭 목록을 불러오는 중…';
    try {
      const record=await rpc('get',{id:button.dataset.id});
      if (request!==current || !panel.isConnected) return;
      if (!record?.type?.startsWith('recovery.') || !record.tabs?.length) throw new Error('복구본이 만료되었습니다. 목록을 새로고침하세요.');
      showTabs(panel,record,beginOpen);
    } catch(error) {
      if (current===request) panel.textContent=error.message;
    }
  });
}

function showTabs(panel,record,beginOpen) {
  const tabs=record.tabs;
  const selected=new Set();
  let matches=tabs.map((_,i)=>i), page=0;
  panel.innerHTML=`<div class="snapshot-body">
    <input type="search" placeholder="제목 또는 URL 검색" aria-label="복구본 제목 또는 URL 검색">
    <div class="snapshot-controls">
      <label class="check"><input type="checkbox" data-all> <span></span></label>
      <span role="status" class="small muted"></span>
      <button data-copy>URL 복사</button><button data-restore class="primary">선택 복원</button>
    </div>
    <div class="snapshot-rows"></div>
    <div class="toolbar snapshot-pages"><button data-prev>이전</button><span></span><button data-next>다음</button></div>
    <p class="small muted">URL을 더블클릭하면 해당 탭만 열립니다. 복원할 때 이미 열린 주소는 건너뜁니다.</p>
  </div>`;
  const find=selector=>panel.querySelector(selector);
  const rows=find('.snapshot-rows'), all=find('[data-all]'), restore=find('[data-restore]');
  const selection=()=>matches.filter(i=>selected.has(i)).map(i=>tabs[i]);
  function update() {
    all.disabled=!matches.length;
    all.checked=matches.length>0 && selected.size===matches.length;
    all.indeterminate=selected.size>0 && !all.checked;
    find('[role=status]').textContent=`${matches.length}개 중 ${selected.size}개 선택`;
    find('[data-copy]').disabled=restore.disabled=!selected.size;
  }
  function render() {
    const start=page*pageSize;
    rows.innerHTML=matches.slice(start,start+pageSize).map(i=>{
      const tab=tabs[i];
      return `<div class="snapshot-row">
        <label><input type="checkbox" data-tab="${i}" ${selected.has(i)?'checked':''}>
          <span class="small muted">${i+1} · 창 ${(tab.windowOrder??0)+1}${tab.pinned?' · 고정':''}</span>
          <strong>${esc(tab.title||tab.url)}</strong></label>
        ${urlLink(tab.url)}
      </div>`;
    }).join('') || '<p>검색 결과가 없습니다.</p>';
    rows.scrollTop=0;
    find('label.check span').textContent=matches.length===tabs.length?'전체 선택':'검색 결과 전체 선택';
    find('.snapshot-pages').hidden=matches.length<=pageSize;
    find('.snapshot-pages span').textContent=`${page+1} / ${Math.ceil(matches.length/pageSize)}`;
    find('[data-prev]').disabled=!page;
    find('[data-next]').disabled=start+pageSize>=matches.length;
    update();
  }
  find('input[type=search]').oninput=event=>{
    const query=event.target.value.trim().toLowerCase();
    matches=tabs.map((_,i)=>i).filter(i=>!query || tabs[i].url.toLowerCase().includes(query) || tabs[i].title?.toLowerCase().includes(query));
    selected.clear();
    page=0;
    render();
  };
  rows.onchange=event=>{
    const i=Number(event.target.dataset.tab);
    if (event.target.checked) selected.add(i); else selected.delete(i);
    update();
  };
  all.onchange=()=>{
    selected.clear();
    if (all.checked) matches.forEach(i=>selected.add(i));
    rows.querySelectorAll('[data-tab]').forEach(box=>box.checked=all.checked);
    update();
  };
  find('[data-prev]').onclick=()=>{page--;render();};
  find('[data-next]').onclick=()=>{page++;render();};
  find('[data-copy]').onclick=()=>copyToClipboard(selection().map(t=>t.url).join('\n'),`URL ${selected.size}개 복사 완료`).catch(e=>toast(e.message,true));
  restore.onclick=async()=>{
    try { await beginOpen(selection(),{restore:true,skipExisting:true,sourceId:record.id}); }
    catch(error) { toast(error.message,true); }
  };
  render();
}
