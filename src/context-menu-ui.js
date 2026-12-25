import { MENU_DEFAULTS, menuSettings } from './context-menu.js';
import { esc, rpc } from './ui.js';

export function mountContextMenuSettings(parent, config) {
  const section = document.createElement('section');
  section.className = 'panel settings-card context-menu-settings';
  section.innerHTML = `<div class="card-head"><div><span class="card-kicker">CONTEXT MENU</span><h2>우클릭 메뉴 커스텀</h2></div></div>
    <p class="small muted">표시 여부·이름·순서를 바꿀 수 있습니다. 아카이빙은 현재 탭의 파일 보관 화면을 열고, 즐겨찾기는 선택한 링크·미디어·주소를 저장합니다.</p>
    <p class="small muted">웹페이지와 확장 아이콘의 우클릭 메뉴에 적용합니다. 탭 표시줄 메뉴는 지원하는 브라우저에서만 표시됩니다. 모든 메뉴를 꺼도 확장 아이콘으로 설정을 열 수 있습니다.</p>
    <form id="context-menu-form"><div id="context-menu-rows"></div><div class="toolbar">
    <button type="submit" class="primary">우클릭 메뉴 저장</button><button type="button" id="context-menu-reset">기본값으로 되돌리기</button></div>
    <p id="context-menu-status" role="status" aria-live="polite" class="small muted"></p></form>`;
  parent.prepend(section);
  let items = menuSettings(config), savedItems = menuSettings(config), saving = false;
  const rows = section.querySelector('#context-menu-rows'), form = section.querySelector('form'), status = section.querySelector('[role=status]');
  const readRows = () => [...rows.children].map(row => ({ id: row.dataset.menuId,
    title: row.querySelector('[data-menu-title]').value, enabled: row.querySelector('[data-menu-enabled]').checked }));
  const render = () => {
    rows.innerHTML = items.map((item, index) => `<div class="context-menu-row" data-menu-id="${item.id}">
      <label class="check"><input type="checkbox" data-menu-enabled aria-label="${esc(MENU_DEFAULTS.find(m => m.id === item.id).title)} 표시" ${item.enabled ? 'checked' : ''}>표시</label>
      <label>메뉴 이름<input data-menu-title aria-label="${item.id} 메뉴 이름" maxlength="60" required value="${esc(item.title)}"></label>
      <div class="toolbar"><button type="button" data-menu-move="-1" aria-label="${esc(item.title)} 위로" ${index === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" data-menu-move="1" aria-label="${esc(item.title)} 아래로" ${index === items.length - 1 ? 'disabled' : ''}>↓</button></div></div>`).join('');
  };
  render();
  form.addEventListener('input', () => { status.textContent = '변경 사항을 적용하려면 우클릭 메뉴 저장을 누르세요.'; });
  rows.addEventListener('click', event => {
    const button = event.target.closest('[data-menu-move]'); if (!button || saving) return;
    items = readRows(); const index = items.findIndex(item => item.id === button.closest('[data-menu-id]').dataset.menuId), next = index + Number(button.dataset.menuMove);
    if (next < 0 || next >= items.length) return;
    [items[index], items[next]] = [items[next], items[index]]; render();
    rows.children[next].querySelector('[data-menu-title]').focus(); status.textContent = '순서를 변경했습니다. 저장하면 적용됩니다.';
  });
  section.querySelector('#context-menu-reset').addEventListener('click', () => {
    items = menuSettings(); render(); status.textContent = '기본값을 불러왔습니다. 저장하면 적용됩니다.';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault(); if (saving) return;
    try {
      const contextMenus = menuSettings(readRows()); saving = true;
      form.querySelectorAll('input,button').forEach(el => { el.disabled = true; });
      await rpc('settings', { contextMenus, expectedContextMenus: savedItems }); items = contextMenus; savedItems = contextMenus;
      status.textContent = '우클릭 메뉴를 저장했습니다. 다음 우클릭부터 적용됩니다.';
    } catch (error) { status.textContent = `저장 실패: ${error.message}`; }
    finally { saving = false; form.querySelectorAll('input,button').forEach(el => { el.disabled = false; });
      rows.children[0].querySelector('[data-menu-move="-1"]').disabled = true;
      rows.lastElementChild.querySelector('[data-menu-move="1"]').disabled = true; }
  });
}
