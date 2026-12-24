import { copyText } from './core.js';
import { $, esc, rpc, toast, copyToClipboard, createMouseMenu, pageJump, updatePageJump } from './ui.js';
import {urlLink,installUrlLinks} from './url-links.js';

const PAGE_SIZE = 20;
export function mountTabOverview(baseWindowId) {
  const privateContext = Boolean(chrome.extension.inIncognitoContext);
  const section = $('#tab-overview'), removers = [];
  const mouseMenu = createMouseMenu(), busyFavorites = new Set();
  let snapshot = null, scope = 'current', page = 0, disposed = false, timer = null, firstEvent = 0, inFlight = false, dirty = false, searchTimer = null, favoriteEpoch = 0;
  let query = $('#tab-search').value;
  const selectedKind = $('#popup-link-kind').value;
  let kind = selectedKind === 'favorites' || selectedKind === 'normal' ? selectedKind : 'all';
  const scopedRows = () => (snapshot?.rows || []).filter(r => scope === 'all' || r.windowId === baseWindowId);
  const on = (target, name, listener) => { target.addEventListener(name, listener); removers.push(() => target.removeEventListener(name, listener)); };
  const watch = (event, listener) => { event.addListener(listener); removers.push(() => event.removeListener(listener)); };
  $('#tabs-next').insertAdjacentHTML('beforebegin', pageJump(0, 1));
  const jump = section.querySelector('[data-page-jump]');
  jump.hidden = true;
  on(jump, 'submit', event => {
    event.preventDefault();
    page = jump.elements.page.valueAsNumber - 1;
    render(true);
  });
  removers.push(installUrlLinks(section,async(link)=>{
    const row=snapshot?.rows.find(item=>item.id===Number(link.closest('[data-tab-row]')?.dataset.tabRow));
    if(!row)throw new Error('탭이 닫혔습니다. 목록을 새로고침해주세요.');
    await chrome.tabs.update(row.id,{active:true});await chrome.windows.update(row.windowId,{focused:true});window.close();
  }));
  function render(resetScroll = false) {
    if (!snapshot || disposed) return;
    const rows = scopedRows(), stats = scope === 'all' ? snapshot.all : snapshot.current;
    $('#current-tab-count').textContent = snapshot.current.total.toLocaleString();
    $('#all-tab-count').textContent = snapshot.all.total.toLocaleString();
    $('#all-window-count').textContent = `${snapshot.all.windows}개 창의 열린 탭`;
    $('#scope-all').title = `${snapshot.all.windows}개 창 · 열린 탭 ${snapshot.all.total}개`;
    $('#scope-all > span').textContent = (privateContext ? '시크릿 창' : '전체 창') + (snapshot.all.windows > 1 ? ` (${snapshot.all.windows})` : '');
    for (const button of section.querySelectorAll('[data-scope]')) { const selected = button.dataset.scope === scope; button.classList.toggle('selected', selected); button.setAttribute('aria-pressed', String(selected)); }
    $('#web-tab-count').textContent = stats.web;
    $('#unique-tab-count').textContent = stats.unique;
    $('#duplicate-tab-count').textContent = stats.duplicates;
    $('#other-tab-count').textContent = stats.other;
    $('#copy').title = scope === 'all' ? '모든 창 URL 복사' : '현재 창 URL 복사';
    $('#copy span').textContent = scope === 'all' ? '전체 URL 복사' : 'URL 복사';
    $('#copy').disabled = stats.web === 0;
    const scopeLabel = scope === 'current' ? '현재 창' : privateContext ? '모든 시크릿 창' : '모든 일반 창';
    $('#copy').setAttribute('aria-label', `${scopeLabel}의 웹 URL ${stats.web}개 복사. 내부·기타 ${stats.other}개 제외`);
    const chart = $('#domain-chart');
    if (stats.domains.length) {
      const segments = stats.domains.slice(0, 3), other = stats.web - segments.reduce((n, item) => n + item.count, 0);
      if (other) segments.push({ host: '그 외', count: other });
      chart.innerHTML = `<div class="domain-bar" role="img" aria-label="웹 탭의 사이트별 개수: ${esc(stats.domains.map(d => `${d.host} ${d.count}개`).join(', '))}">${segments.map((d, i) => `<span class="domain-segment tone-${i}" style="width:${100 * d.count / stats.web}%" title="${esc(d.host)} · ${d.count}개"></span>`).join('')}</div><div class="domain-legend">${segments.map((d, i) => `<button class="domain-chip tone-text-${i}" data-domain="${d.host === '그 외' ? '' : esc(d.host)}" ${d.host === '그 외' ? 'disabled' : ''} title="${esc(d.host)} ${d.count}개${d.host === '그 외' ? '' : ' · 이 사이트 검색'}">${esc(d.host)} <b>${d.count}</b></button>`).join('')}</div>`;
    } else chart.innerHTML = '<p class="domain-empty">웹 주소가 있는 탭을 열면 사이트별 비중이 표시됩니다.</p>';
    const favoriteCount = rows.filter(r => r.favorite).length;
    $('#popup-link-kind').options[2].textContent = `즐겨찾기 ${favoriteCount}`;
    const needle = query.trim().toLocaleLowerCase(), filtered = rows.filter(r => (kind === 'all' || (kind === 'favorites' ? r.favorite : !r.favorite)) && `${r.title}\n${r.url}`.toLocaleLowerCase().includes(needle)).sort((a, b) => Number(b.savable) - Number(a.savable));
    page = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
    const visible = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), list = $('#popup-tab-list'), scroll = resetScroll ? 0 : list.scrollTop;
    const frequency = new Map(); for (const row of rows) if (row.savable) frequency.set(row.key, (frequency.get(row.key) || 0) + 1);
    list.innerHTML = visible.length ? visible.map((r, i) => `<div class="popup-tab-item ${r.active ? 'active-tab' : ''}" data-tab-row="${r.id}" role="listitem"><span class="tab-number">${page * PAGE_SIZE + i + 1}</span><div class="popup-tab-main"><button class="popup-tab-focus" data-focus-tab="${r.id}" title="${esc(r.title)}&#10;${esc(r.url || '주소 로딩 중')}" aria-label="${esc(r.title)} 탭으로 이동"><span class="popup-tab-title">${esc(r.title)}${r.active ? '<em>활성</em>' : ''}</span></button>${r.savable ? urlLink(r.url,'popup-tab-url') : `<span class="popup-tab-url">${esc(r.url || '주소 로딩 중')}</span>`}<span class="tab-row-flags">${r.favorite ? '<span class="popup-favorite-label">즐겨찾기 · </span>' : ''}${scope === 'all' ? `창 ${r.windowNumber} · ` : ''}${!r.savable ? '<span class="tab-excluded" title="전체 개수에는 포함되지만 URL 저장·일괄 복사에서는 제외됩니다.">저장 제외</span>' : frequency.get(r.key) > 1 ? `<span class="tab-duplicate">같은 URL ${frequency.get(r.key)}개</span>` : ''}</span></div>${r.savable && !privateContext ? `<button class="favorite-star popup-star ${r.favorite ? 'is-favorite' : ''}" data-favorite-tab="${r.id}" aria-pressed="${!!r.favorite}" aria-label="${esc(r.title)} ${r.favorite ? '일반 링크로 이동' : '즐겨찾기 추가'}" title="${r.favorite ? '일반 링크로 이동' : '즐겨찾기 추가'}" ${busyFavorites.has(r.key) ? 'disabled' : ''}>${r.favorite ? '★' : '☆'}</button>` : ''}<button class="copy-tab" data-copy-tab="${r.id}" ${!r.url ? 'disabled' : ''} title="이 URL만 복사" aria-label="${esc(r.title)}의 URL 복사">복사</button></div>`).join('') : `<p class="popup-list-message">${needle ? '검색 결과가 없습니다.' : kind === 'favorites' ? '즐겨찾기로 지정한 열린 탭이 없습니다. ☆를 눌러 추가하세요.' : '이 범위에 열린 탭이 없습니다.'}</p>`;
    list.scrollTop = scroll;
    $('#overview-status').textContent = needle || kind !== 'all' ? `${kind === 'favorites' ? '즐겨찾기' : kind === 'normal' ? '일반 URL' : '검색'} ${filtered.length}개 / 전체 ${stats.total}개` : `총 ${stats.total}개${filtered.length ? ` · ${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, filtered.length)}번째` : ''}`;
    $('#overview-status').classList.remove('error-text');
    $('#tabs-previous').disabled = page === 0; $('#tabs-next').disabled = (page + 1) * PAGE_SIZE >= filtered.length;
    const pageInput = jump.elements.page;
    const requestedPage = !resetScroll && document.activeElement === pageInput ? pageInput.value : null;
    updatePageJump(jump, page, Math.max(1, Math.ceil(filtered.length / PAGE_SIZE)));
    if (requestedPage !== null && !jump.hidden) pageInput.value = requestedPage;
  }
  async function refresh() {
    if (disposed) return;
    if (inFlight) { dirty = true; return; }
    inFlight = true; const epoch = favoriteEpoch; section.setAttribute('aria-busy', 'true'); $('#overview-refresh').disabled = true;
    try { const next = await rpc('tabOverview', { baseWindowId }); if (!disposed) { if (epoch !== favoriteEpoch) dirty = true; else { snapshot = next; render(); } } }
    catch (error) { if (!disposed) { $('#overview-status').textContent = '현황 갱신 실패 · 새로고침을 눌러주세요.'; $('#overview-status').classList.add('error-text'); toast(error.message, true); } }
    finally {
      inFlight = false;
      if (!disposed) { section.setAttribute('aria-busy', 'false'); $('#overview-refresh').disabled = false; if (dirty) { dirty = false; scheduleRefresh(); } }
    }
  }
  function scheduleRefresh() {
    if (disposed || document.hidden) return;
    const now = performance.now(); firstEvent ||= now;
    clearTimeout(timer); timer = setTimeout(() => { timer = null; firstEvent = 0; refresh(); }, Math.min(200, Math.max(0, 1000 - (now - firstEvent))));
  }
  async function setTabFavorite(row, value) {
    if (busyFavorites.has(row.key)) return;
    busyFavorites.add(row.key); render();
    try {
      await rpc('favoriteUrl',{url:row.url,title:row.title,value});
      if (disposed) return;
      favoriteEpoch++; for (const item of snapshot.rows) if (item.key === row.key) item.favorite = value;
      toast(value ? '즐겨찾기에 저장했습니다. 기존 메모는 유지됩니다.' : '일반 링크로 옮겼습니다.'); await refresh();
    } catch (error) { if (!disposed) toast(error.message,true); }
    finally { busyFavorites.delete(row.key); if (!disposed) render(); }
  }
  on(section, 'click', async event => {
    try {
      const button = event.target.closest('button'); if (!button || button.disabled) return;
      if (button.form === jump) return;
      if (button.dataset.scope) { clearTimeout(searchTimer); scope = button.dataset.scope; page = 0; render(true); }
      else if (button.dataset.domain !== undefined) { clearTimeout(searchTimer); query = button.dataset.domain; $('#tab-search').value = query; page = 0; render(true); $('#tab-search').focus(); }
      else if (button.id === 'overview-refresh') await refresh();
      else if (button.id === 'tabs-previous') { page--; render(true); }
      else if (button.id === 'tabs-next') { page++; render(true); }
      else if (button.dataset.favoriteTab) { const row = snapshot.rows.find(r => r.id === Number(button.dataset.favoriteTab)); if (row?.savable) await setTabFavorite(row,!row.favorite); }
      else if (button.dataset.copyTab) {
        const row = snapshot.rows.find(r => r.id === Number(button.dataset.copyTab)); if (row?.url) await copyToClipboard(row.url, 'URL 1개를 복사했습니다.');
      } else if (button.dataset.focusTab) {
        const row = snapshot.rows.find(r => r.id === Number(button.dataset.focusTab)); if (!row) return;
        await chrome.tabs.update(row.id, { active: true }); await chrome.windows.update(row.windowId, { focused: true }); window.close();
      }
    } catch (error) { toast(`탭이 닫혔거나 작업을 완료하지 못했습니다. ${error.message}`, true); scheduleRefresh(); }
  });
  on(section,'contextmenu',event => {
    const target = event.target.closest('[data-tab-row]'), row = snapshot?.rows.find(r => r.id === Number(target?.dataset.tabRow));
    if (!row?.savable) return;
    event.preventDefault(); const want = !row.favorite, rect = target.getBoundingClientRect();
    mouseMenu.open([
      ...(!privateContext ? [{ label:want ? '★ 즐겨찾기에 추가' : '▱ 일반 링크로 이동',run:() => setTabFavorite(row,want) }] : []),
      { label:'새 탭에서 링크 열기',run:() => chrome.tabs.create({url:row.url,active:true}) },
      { label:'URL 복사',run:() => copyToClipboard(row.url,'URL을 복사했습니다.') }
    ],event.clientX || rect.left+20,event.clientY || rect.top+15);
  });
  on($('#popup-link-kind'),'change',() => { clearTimeout(searchTimer); mouseMenu.hide(); kind = $('#popup-link-kind').value; page = 0; render(true); });
  on($('#tab-search'), 'input', event => {
    query = event.currentTarget.value;
    page = 0;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => render(true), 120);
  });
  on($('#copy'), 'click', async () => {
    $('#copy').disabled = true;
    try { const result = await rpc('tabs', { baseWindowId, all: scope === 'all' }); await copyToClipboard(copyText(result.rows), `${result.rows.length}개 URL 복사 완료 · 내부·기타 ${result.excluded.length}개 제외`); }
    catch (error) { toast(error.message, true); }
    finally { if (!disposed) $('#copy').disabled = !(scope === 'all' ? snapshot?.all.web : snapshot?.current.web); }
  });
  watch(chrome.tabs.onCreated, scheduleRefresh); watch(chrome.tabs.onRemoved, scheduleRefresh);
  watch(chrome.tabs.onMoved, scheduleRefresh); watch(chrome.tabs.onAttached, scheduleRefresh); watch(chrome.tabs.onDetached, scheduleRefresh);
  watch(chrome.tabs.onReplaced, scheduleRefresh);
  watch(chrome.runtime.onMessage,message => { if (message?.event === 'changed' && (!message.topic || message.topic === 'library')) scheduleRefresh(); });
  watch(chrome.tabs.onActivated, scheduleRefresh); watch(chrome.windows.onRemoved, scheduleRefresh);
  watch(chrome.tabs.onUpdated, (_id, change) => { if (change.url !== undefined || change.title !== undefined || change.pinned !== undefined || change.status === 'complete') scheduleRefresh(); });
  on(document, 'visibilitychange', () => { clearTimeout(timer); timer = null; firstEvent = 0; if (!document.hidden) refresh(); });
  const dispose = () => { disposed = true; clearTimeout(timer); clearTimeout(searchTimer); for (const remove of removers) remove(); mouseMenu.dispose(); busyFavorites.clear(); snapshot = null; };
  window.addEventListener('pagehide', dispose, { once: true });
  refresh(); return { refresh, dispose };
}
