/**
 * @fileoverview Dedicated Language settings view (`view=language`).
 * Lets users switch cleanly between Auto (browser locale), Korean, and English
 * with instant zero-reload preview across Manager, Popup, dialogs, and context menus.
 */

import { dateText, esc, toast } from './ui.js';
import {
  getLanguage,
  getLocale,
  readLanguagePref,
  resolveLanguage,
  setLanguage,
  translateTree,
  writeLanguagePref,
} from './i18n.js';

const LANGUAGE_CHOICES = [
  {
    id: 'auto',
    flag: '🌐',
    nativeName: '자동 · Auto (Browser Language)',
    descKo: '브라우저 언어에 맞춰 한국어 또는 영어를 자동으로 선택합니다.',
    descEn: 'Automatically matches Korean or English based on your browser language.',
  },
  {
    id: 'ko',
    flag: '🇰🇷',
    nativeName: '한국어 (Korean)',
    descKo: '모든 메뉴, 팝업, 안내 문구와 우클릭 메뉴를 한국어로 표시합니다.',
    descEn: 'Display all menus, popup, dialogs, and right-click menus in Korean.',
  },
  {
    id: 'en',
    flag: '🇺🇸',
    nativeName: 'English (영어)',
    descKo: '모든 메뉴, 팝업, 안내 문구와 우클릭 메뉴를 영어로 표시합니다.',
    descEn: 'Display all menus, popup, dialogs, and right-click menus in English.',
  },
];

/**
 * Renders the dedicated Language tab inside `container`.
 *
 * @param {HTMLElement} container
 */
export async function renderLanguageView(container) {
  let pref = await readLanguagePref();
  const browserLocale = globalThis.navigator?.language || 'ko-KR';

  const paint = () => {
    if (!container.isConnected) return;
    const active = resolveLanguage(pref, browserLocale);
    const isEn = active === 'en';
    const activeLabel = isEn ? 'English' : '한국어 (Korean)';
    const modeLabel = pref === 'auto'
      ? (isEn ? `Auto (${browserLocale})` : `자동 (${browserLocale})`)
      : (isEn ? 'Manual override' : '수동 선택');

    container.innerHTML = `<div class="lang-studio" data-no-i18n><div class="backup-summary-bar panel theme-summary-bar">
      <div class="backup-summary-item">
        <span class="card-kicker">ACTIVE LANGUAGE</span>
        <strong data-no-i18n>${esc(activeLabel)}</strong>
      </div>
      <div class="backup-summary-item">
        <span class="card-kicker">SELECTION MODE</span>
        <strong data-no-i18n>${esc(modeLabel)}</strong>
      </div>
      <div class="backup-summary-item">
        <span class="card-kicker">DATE &amp; NUMBER FORMAT</span>
        <strong data-no-i18n>${esc(getLocale())} · ${esc(dateText(Date.now()))}</strong>
      </div>
      <div class="toolbar">
        <span class="pill">${isEn ? 'Synced in 9-Area Backup' : '9대 백업 · 동기화 자동 포함'}</span>
      </div>
    </div>

    <div class="settings-grid">
      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">DISPLAY LANGUAGE</span>
              <h2>${isEn ? 'Choose Interface Language' : '표시 언어 선택'}</h2>
            </div>
            <span class="pill" data-no-i18n>${isEn ? 'EN' : 'KO'}</span>
          </div>
          <p class="small muted">${isEn
            ? 'Changes apply immediately to this workspace, the extension popup, dialogs, and browser right-click menus without reloading.'
            : '언어를 고르면 새로고침 없이 관리 화면, 확장 팝업, 확인 창, 브라우저 우클릭 메뉴에 즉시 적용됩니다.'}</p>
          <div class="lang-card-grid" role="radiogroup" aria-label="${isEn ? 'Display language' : '표시 언어 선택'}">
            ${LANGUAGE_CHOICES.map(choice => {
              const selected = pref === choice.id;
              return `<button type="button" class="lang-card${selected ? ' active' : ''}" data-lang-choice="${esc(choice.id)}" role="radio" aria-checked="${selected}" data-no-i18n>
                <span class="lang-card-flag" aria-hidden="true">${choice.flag}</span>
                <span class="lang-card-copy">
                  <strong>${esc(choice.nativeName)}${selected ? ' <span class="theme-check-dot" aria-hidden="true">✓</span>' : ''}</strong>
                  <small>${esc(isEn ? choice.descEn : choice.descKo)}</small>
                </span>
              </button>`;
            }).join('')}
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">USER DATA SAFETY</span>
              <h2>${isEn ? 'What Gets Translated' : '번역 적용 범위 안내'}</h2>
            </div>
          </div>
          <div class="sub-box">
            <strong>${isEn ? 'Interface Only — Your Saved Data Stays Untouched' : '앱 인터페이스만 번역 · 저장한 개인 자료는 원본 그대로 유지'}</strong>
            <p class="small muted">${isEn
              ? 'Menus, buttons, tooltips, dialogs, popup controls, right-click menus, and date formats follow your chosen language. Your saved link titles, URLs, memos, tags, and custom folder names are never modified.'
              : '메뉴·버튼·툴팁·확인 창·팝업·우클릭 메뉴·날짜 형식이 선택한 언어로 즉시 바뀝니다. 직접 저장한 링크 제목·URL·메모·태그·폴더 이름은 절대 변경되지 않습니다.'}</p>
          </div>
          <div class="toolbar">
            <button type="button" data-action="go-theme">${isEn ? 'Open Theme Studio' : '🎨 테마 탭 열기'}</button>
            <button type="button" data-action="go-settings">${isEn ? 'Open Settings' : '일반 설정 열기'}</button>
          </div>
        </section>
      </div>

      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">LIVE PREVIEW</span>
              <h2>${isEn ? 'Live Interface Preview' : '실시간 언어 미리보기'}</h2>
            </div>
            <span class="pill" data-no-i18n>${isEn ? 'English' : '한국어'}</span>
          </div>
          <div class="theme-live-preview lang-live-preview" data-no-i18n>
            <div class="tlp-toolbar">
              <button type="button" class="primary" tabindex="-1">${isEn ? 'Save current window tabs' : '현재 창 탭 저장'}</button>
              <button type="button" tabindex="-1">${isEn ? 'Manage Tab Groups' : '탭 묶음 관리'}</button>
              <span class="category-badge">${isEn ? '💻 Dev' : '💻 개발'}</span>
            </div>
            <div class="tlp-list">
              <div class="tlp-row is-selected">
                <span class="tlp-check" aria-hidden="true">✓</span>
                <div class="tlp-copy">
                  <strong>${isEn ? 'Work Tabs · 7 tabs' : '작업 탭 묶음 · 7개 탭'}</strong>
                  <small>${isEn ? `3 selected · Last saved ${dateText(Date.now())}` : `3개 선택 · 최근 저장 ${dateText(Date.now())}`}</small>
                </div>
                <span class="tlp-tag">${isEn ? 'Open' : '열려 있음'}</span>
              </div>
              <div class="tlp-row">
                <span class="tlp-check empty" aria-hidden="true"></span>
                <div class="tlp-copy">
                  <strong>${isEn ? 'Right-Click Menu: URL Drawer · Add to Favorites' : '우클릭 메뉴: URL 서랍 · 즐겨찾기에 추가'}</strong>
                  <small>${isEn ? 'Encrypted Backup · Secret Folder · Unified Trash' : '암호화 백업 · 보안 폴더 · 통합 휴지통'}</small>
                </div>
              </div>
            </div>
          </div>
          <p class="small muted" style="margin:12px 0 0">${isEn
            ? 'Destructive deletion prompts accept "DELETE" in English mode (or "삭제합니다" in Korean).'
            : '영구 파쇄 확인 창에서는 영어 모드일 때 "DELETE"로, 한국어 모드일 때 "삭제합니다"로 입력할 수 있습니다.'}</p>
        </section>
      </div>
    </div></div>`;

    for (const card of container.querySelectorAll('[data-lang-choice]')) {
      card.onclick = async () => {
        const nextPref = card.dataset.langChoice;
        try {
          pref = await writeLanguagePref(nextPref);
          const nextActive = resolveLanguage(pref, browserLocale);
          setLanguage(nextActive);
          document.documentElement.lang = nextActive;
          document.documentElement.dataset.lang = nextActive;
          document.title = nextActive === 'en' ? 'URL Drawer' : 'URL 서랍';
          if (document.body) translateTree(document.body, nextActive);
          paint();
          document.dispatchEvent(new CustomEvent('drawer-language-changed', { detail: { lang: nextActive, pref } }));
          toast(nextActive === 'en'
            ? (pref === 'auto' ? `Language set to Auto (${browserLocale} → English).` : 'Display language switched to English.')
            : (pref === 'auto' ? `자동 언어 설정(${browserLocale} → 한국어)을 적용했습니다.` : '표시 언어를 한국어로 변경했습니다.'));
        } catch (err) {
          toast(err.message, true);
        }
      };
    }
  };

  paint();

  // Keep preview synced if language changed from another tab
  const onExternalLang = () => {
    if (!container.isConnected) {
      document.removeEventListener('drawer-language-changed', onExternalLang);
      return;
    }
    readLanguagePref().then(saved => {
      if (saved !== pref || getLanguage() !== resolveLanguage(pref, browserLocale)) {
        pref = saved;
        paint();
      }
    });
  };
  document.addEventListener('drawer-language-changed', onExternalLang);
}
