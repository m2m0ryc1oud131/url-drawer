/**
 * @fileoverview Settings view module.
 * Focuses exclusively on appearance, startup/recovery preferences, storage usage,
 * and right-click context menu customization. Backup/sync lives in `backup-ui.js`.
 */

import { $, esc, sizeText, toast } from './ui.js';
import { activeSeasonTheme, readSeasonThemeMode, writeSeasonThemeMode } from './season-theme.js';
import { mountContextMenuSettings } from './context-menu-ui.js';

/**
 * Renders a single preference row with a modern accessible CSS toggle switch.
 *
 * @param {string} key
 * @param {string} title
 * @param {string} detail
 * @param {boolean} checked
 * @returns {string}
 */
function switchRow(key, title, detail, checked) {
  return `<div class="setting-row">
    <div class="setting-copy">
      <strong>${esc(title)}</strong>
      <p id="setting-${esc(key)}-help">${esc(detail)}</p>
    </div>
    <label class="switch-control">
      <input type="checkbox" role="switch" data-setting="${esc(key)}"
        aria-label="${esc(title)}" aria-describedby="setting-${esc(key)}-help" ${checked ? 'checked' : ''}>
      <span class="switch-track" aria-hidden="true"></span>
    </label>
  </div>`;
}

/**
 * Renders the Settings screen inside `container`.
 *
 * @param {HTMLElement} container
 * @param {{ settings: Record<string, any>, used: number, limit: number }} initState
 */
export async function renderSettingsView(container, initState) {
  const config = initState.settings;
  const usedRatio = initState.limit ? Math.min(100, Math.round((initState.used / initState.limit) * 100)) : 0;
  const currentMode = await readSeasonThemeMode();
  const seasonActive = activeSeasonTheme(new Date(), currentMode) === 'christmas';

  const modeOption = (value, label) => `<button type="button" class="segment-btn${currentMode === value ? ' active' : ''}"
    data-season-mode="${value}" aria-pressed="${currentMode === value}">${esc(label)}</button>`;

  container.innerHTML = `<div class="settings-grid">
    <div class="settings-col settings-col-left">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">APPEARANCE</span>
            <h2>외관 및 시즌 테마</h2>
          </div>
          <span id="season-status-pill" class="pill${seasonActive ? ' pill-holiday' : ''}">
            ${seasonActive ? '🎄 크리스마스 적용 중' : '기본 테마'}
          </span>
        </div>
        <p class="small muted">12월 24~25일에 크리스마스 축제 테마와 은은한 눈 효과를 적용하고, 12월 26일 00:00에 원래 테마로 자동 복구합니다. OS의 동작 줄이기 설정을 존중합니다.</p>
        <div class="segmented-control" role="group" aria-label="시즌 테마 모드 선택">
          ${modeOption('auto', '자동 (12/24~25)')}
          ${modeOption('christmas', '항상 켜기 (미리보기)')}
          ${modeOption('off', '끄기')}
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">BEHAVIOR</span>
            <h2>서랍 열기와 시작 동작</h2>
          </div>
        </div>
        ${switchRow('multipleDrawerTabs', '관리 창 중복 열기 허용', '켜면 확장 팝업에서 열 때마다 새 관리 탭을 엽니다. 끄면 이미 열린 관리 탭으로 이동합니다.', Boolean(config.multipleDrawerTabs))}
        ${switchRow('autoStart', '브라우저 시작 시 자동 복구 동작', '브라우저를 시작하거나 확장을 새로고침할 때 아래 두 복구 설정을 적용합니다.', Boolean(config.autoStart))}
        ${switchRow('startupPrompt', '시작 시 복구 화면 자동 표시', '자동 동작을 켠 상태에서 이전 저장본이 있으면 복구 화면을 한 번 엽니다.', Boolean(config.startupPrompt))}
        ${switchRow('autoRestore', '시작 시 이전 탭 자동 복원', '이미 열린 주소를 건너뛰고 이전 저장본의 첫 20개까지 순차적으로 엽니다.', Boolean(config.autoRestore))}
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">RECOVERY & STORAGE</span>
            <h2>자동 복구와 저장 공간</h2>
          </div>
        </div>
        ${switchRow('automatic', '자동 복구본 저장', '탭이 바뀔 때 복구 스냅샷을 갱신합니다. 최대 3세대, 전체 복구 데이터 3 MB 이내입니다.', Boolean(config.automatic))}
        <div class="storage-card">
          <div class="storage-card-meta">
            <strong>브라우저 내부 저장소</strong>
            <span>${esc(sizeText(initState.used))} / ${esc(sizeText(initState.limit))} (${usedRatio}%)</span>
          </div>
          <progress max="100" value="${usedRatio}" aria-label="브라우저 저장 공간 사용률"></progress>
          <p class="small muted">저장한 링크·탭 묶음은 자동 삭제하지 않습니다. 삭제한 항목은 <strong>휴지통</strong>에 보관되며, 암호화 백업·동기화·마이그레이션·권한·데이터 파쇄는 왼쪽 전용 메뉴에서 관리할 수 있습니다.</p>
        </div>
        <div class="toolbar">
          <button type="button" data-action="go-backup" class="primary">암호화 백업 열기</button>
          <button type="button" data-action="go-sync">동기화 열기</button>
          <button type="button" data-action="go-permissions">권한 관리</button>
          <button type="button" data-action="go-opening">탭 열기 설정</button>
        </div>
      </section>
    </div>

    <div class="settings-col settings-col-right" id="settings-right-col"></div>
  </div>`;

  const rightCol = $('#settings-right-col', container);
  mountContextMenuSettings(rightCol, config.contextMenus);

  const storageTip = document.createElement('section');
  storageTip.className = 'panel settings-card';
  storageTip.innerHTML = `<div class="card-head">
      <div>
        <span class="card-kicker">SHORTCUTS & INFO</span>
        <h2>도움말 · 단축키 · 후원</h2>
      </div>
    </div>
    <p class="small muted">Windows 탐색기 스타일 단축키(<kbd>Ctrl+A</kbd>, <kbd>F2</kbd>, <kbd>Delete</kbd>, <kbd>↑/↓</kbd>, <kbd>/</kbd>), 최신 업데이트 내역, 오픈소스 라이선스 및 자율 후원 정보는 <strong>프로그램 정보</strong> 탭에서 확인할 수 있습니다.</p>
    <div class="toolbar">
      <button type="button" data-action="go-about">프로그램 정보 열기</button>
      <a class="button-link" href="privacy.html" target="_blank" rel="noopener noreferrer">개인정보와 보관 안내</a>
    </div>`;
  rightCol.append(storageTip);

  const modeGroup = $('.segmented-control', container);
  const statusPill = $('#season-status-pill', container);
  const modeMessages = {
    auto: '크리스마스 시즌 테마 자동 적용(12/24~25, 26일 복구)으로 설정했습니다.',
    christmas: '크리스마스 축제 테마 미리보기를 켰습니다.',
    off: '시즌 테마를 끄고 기본 테마로 전환했습니다.',
  };

  modeGroup?.addEventListener('click', async event => {
    const button = event.target.closest('[data-season-mode]');
    if (!button) return;
    const nextMode = button.dataset.seasonMode;
    try {
      await writeSeasonThemeMode(nextMode);
      for (const el of modeGroup.querySelectorAll('[data-season-mode]')) {
        const selected = el.dataset.seasonMode === nextMode;
        el.classList.toggle('active', selected);
        el.setAttribute('aria-pressed', String(selected));
      }
      const isHoliday = activeSeasonTheme(new Date(), nextMode) === 'christmas';
      if (statusPill) {
        statusPill.textContent = isHoliday ? '🎄 크리스마스 적용 중' : '기본 테마';
        statusPill.classList.toggle('pill-holiday', isHoliday);
      }
      toast(modeMessages[nextMode] || '테마 설정을 저장했습니다.');
    } catch (error) {
      toast(error.message, true);
    }
  });
}
