/**
 * @fileoverview Dedicated Theme Studio UI (`view=theme`).
 * Gives users live full customization over color scheme, 8 curated presets,
 * custom accent hex colors, typography scale, density, corner radius,
 * ambient background effects, and Christmas seasonal theme mode.
 */

import { $, esc, toast } from './ui.js';
import {
  QUICK_ACCENTS,
  THEME_PRESETS,
  applyThemeToDocument,
  normalizeHexColor,
  readThemePrefs,
  resetThemePrefs,
  resolveColorScheme,
  writeThemePrefs,
} from './theme.js';
import { activeSeasonTheme, readSeasonThemeMode, writeSeasonThemeMode } from './season-theme.js';

const SCHEME_LABELS = {
  system: '시스템 따르기',
  light: '라이트',
  dark: '다크',
};
const FONT_LABELS = {
  small: '작게',
  medium: '기본',
  large: '크게',
};
const DENSITY_LABELS = {
  compact: '조밀하게',
  normal: '기본',
  comfortable: '여유롭게',
};
const RADIUS_LABELS = {
  sharp: '각지게',
  rounded: '부드럽게',
  pill: '둥글게',
};
const AMBIENT_OPTIONS = [
  { id: 'none', icon: '○', label: '없음', desc: '깔끔한 단색 배경' },
  { id: 'aurora', icon: '✦', label: '오로라', desc: '테마색 상단 빛 번짐' },
  { id: 'dots', icon: '⁘', label: '도트 캔버스', desc: '은은한 점 패턴' },
  { id: 'grid', icon: '⊞', label: '모눈 그리드', desc: '정돈된 격자 노트' },
  { id: 'snow', icon: '❄', label: '눈 내림', desc: '은은한 눈송이 효과' },
];

function presetById(id) {
  return THEME_PRESETS.find(p => p.id === id) || THEME_PRESETS[0];
}

/**
 * Renders the dedicated Theme Studio view inside `container`.
 *
 * @param {HTMLElement} container
 */
export async function renderThemeView(container) {
  let [prefs, seasonMode] = await Promise.all([readThemePrefs(), readSeasonThemeMode()]);
  const darkQuery = window.matchMedia?.('(prefers-color-scheme: dark)');

  const effectiveScheme = () => resolveColorScheme(prefs.colorScheme, Boolean(darkQuery?.matches));
  const isHolidayActive = () => activeSeasonTheme(new Date(), seasonMode) === 'christmas';

  const applyNow = () => {
    applyThemeToDocument(prefs, {
      seasonTheme: isHolidayActive() ? 'christmas' : '',
      systemPrefersDark: Boolean(darkQuery?.matches),
    });
  };

  const paint = () => {
    if (!container.isConnected) return;
    const scheme = effectiveScheme();
    const holiday = isHolidayActive();
    const activePreset = presetById(prefs.preset);
    const pickerHex = prefs.customAccent || activePreset.lightPreview[2];

    const segBtn = (group, value, label, current) => `<button type="button" class="segment-btn${current === value ? ' active' : ''}"
      data-theme-group="${group}" data-theme-value="${value}" aria-pressed="${current === value}">${esc(label)}</button>`;

    const seasonBtn = (value, label) => `<button type="button" class="segment-btn${seasonMode === value ? ' active' : ''}"
      data-season-mode="${value}" aria-pressed="${seasonMode === value}">${esc(label)}</button>`;

    container.innerHTML = `<div class="backup-summary-bar panel theme-summary-bar">
      <div class="backup-summary-item">
        <span class="card-kicker">ACTIVE THEME</span>
        <strong>${holiday ? '🎄 크리스마스 축제 테마' : esc(activePreset.name)}${!holiday && prefs.customAccent ? ` · 커스텀 ${esc(prefs.customAccent.toUpperCase())}` : ''}</strong>
      </div>
      <div class="backup-summary-item">
        <span class="card-kicker">APPEARANCE</span>
        <strong>${esc(SCHEME_LABELS[prefs.colorScheme])} (${scheme === 'dark' ? '다크 표시' : '라이트 표시'})</strong>
      </div>
      <div class="backup-summary-item">
        <span class="card-kicker">LAYOUT</span>
        <strong>글자 ${esc(FONT_LABELS[prefs.fontSize])} · 밀도 ${esc(DENSITY_LABELS[prefs.density])} · ${esc(RADIUS_LABELS[prefs.radius])}</strong>
      </div>
      <div class="toolbar">
        <button type="button" id="theme-reset-all">기본 테마로 초기화</button>
      </div>
    </div>

    <div class="settings-grid theme-studio-grid">
      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">APPEARANCE MODE</span>
              <h2>화면 모드</h2>
            </div>
            <span class="pill">${scheme === 'dark' ? '🌙 다크 적용 중' : '☀️ 라이트 적용 중'}</span>
          </div>
          <p class="small muted">브라우저·OS 설정을 자동으로 따르거나, 원하는 라이트·다크 모드로 고정할 수 있습니다. 관리 화면과 확장 팝업에 즉시 함께 적용됩니다.</p>
          <div class="segmented-control" role="group" aria-label="화면 모드 선택">
            ${segBtn('colorScheme', 'system', '시스템 따르기', prefs.colorScheme)}
            ${segBtn('colorScheme', 'light', '☀️ 라이트', prefs.colorScheme)}
            ${segBtn('colorScheme', 'dark', '🌙 다크', prefs.colorScheme)}
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">COLOR PRESETS</span>
              <h2>상시 컬러 프리셋 (8종)</h2>
            </div>
            <span class="pill">${esc(activePreset.name)}</span>
          </div>
          <p class="small muted">라이트·다크 모드별로 전용 조색된 8가지 테마입니다. 클릭하면 전체 화면에 즉시 반영됩니다.</p>
          ${holiday ? '<p class="status-banner small">🎄 현재 크리스마스 시즌 테마가 활성 상태라 시즌 색상이 우선 표시되고 있습니다. 아래에서 시즌 테마를 끄면 선택한 상시 프리셋이 바로 보입니다.</p>' : ''}
          <div class="theme-preset-grid" role="radiogroup" aria-label="상시 컬러 프리셋 선택">
            ${THEME_PRESETS.map(p => {
              const [side, bg, acc] = scheme === 'dark' ? p.darkPreview : p.lightPreview;
              const selected = prefs.preset === p.id && !prefs.customAccent;
              const baseSelected = prefs.preset === p.id;
              return `<button type="button" class="theme-preset-card${baseSelected ? ' active' : ''}" data-preset="${esc(p.id)}" role="radio" aria-checked="${baseSelected}">
                <span class="theme-mini-window" style="--mp-side:${side};--mp-bg:${bg};--mp-acc:${acc}" aria-hidden="true">
                  <span class="mp-sidebar"><i></i><i></i><i></i></span>
                  <span class="mp-main">
                    <span class="mp-bar"></span>
                    <span class="mp-rows"><i></i><i></i></span>
                  </span>
                </span>
                <span class="theme-preset-meta">
                  <strong>${esc(p.name)}${selected ? ' <span class="theme-check-dot" aria-hidden="true">✓</span>' : ''}</strong>
                  <small>${esc(p.tagline)}</small>
                </span>
              </button>`;
            }).join('')}
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">SEASONAL THEME</span>
              <h2>크리스마스 시즌 테마</h2>
            </div>
            <span class="pill${holiday ? ' pill-holiday' : ''}">${holiday ? '🎄 적용 중' : '대기 중'}</span>
          </div>
          <p class="small muted">12월 24~25일에 홀리 크랜베리·샴페인 골드 컬러와 은은한 눈 효과를 자동 적용하고, 12월 26일 00:00에 설정해 둔 상시 테마로 자동 복구합니다.</p>
          <div class="segmented-control" role="group" aria-label="크리스마스 시즌 테마 모드">
            ${seasonBtn('auto', '자동 (12/24~25)')}
            ${seasonBtn('christmas', '항상 켜기 (미리보기)')}
            ${seasonBtn('off', '끄기')}
          </div>
        </section>
      </div>

      <div class="settings-col">
        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">CUSTOM ACCENT</span>
              <h2>내 커스텀 강조색</h2>
            </div>
            <span class="pill">${prefs.customAccent ? esc(prefs.customAccent.toUpperCase()) : '프리셋 기본색'}</span>
          </div>
          <p class="small muted">원하는 강조색을 직접 고르면 버튼·선택 강조·차트 색상이 라이트/다크 명암비에 맞춰 자동 조화됩니다.</p>
          <div class="theme-accent-picker-row">
            <label class="theme-color-well" title="색상 피커 열기">
              <input type="color" id="theme-accent-color" value="${esc(pickerHex)}" aria-label="커스텀 강조색 선택">
              <span class="theme-color-swatch" style="background:${esc(pickerHex)}" aria-hidden="true"></span>
            </label>
            <input type="text" id="theme-accent-hex" value="${esc(prefs.customAccent || pickerHex)}" maxlength="7" spellcheck="false" aria-label="HEX 색상 코드" placeholder="#116b55">
            <button type="button" id="theme-accent-apply" class="primary">적용</button>
            <button type="button" id="theme-accent-clear" ${prefs.customAccent ? '' : 'disabled'}>기본색 복원</button>
          </div>
          <div class="theme-swatch-row" role="group" aria-label="빠른 강조색 추천">
            ${QUICK_ACCENTS.map(item => `<button type="button" class="theme-swatch-dot${prefs.customAccent === item.hex ? ' active' : ''}" data-quick-accent="${esc(item.hex)}" style="--sw:${esc(item.hex)}" title="${esc(item.label)} (${esc(item.hex)})" aria-label="${esc(item.label)} 강조색 적용"></button>`).join('')}
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">TYPOGRAPHY &amp; DENSITY</span>
              <h2>글자 크기 · 목록 밀도 · 모서리</h2>
            </div>
          </div>

          <div class="theme-control-block">
            <div class="theme-control-head">
              <strong>글자 크기</strong>
              <span class="small muted">${prefs.fontSize === 'small' ? '13px · 정보량 우선' : prefs.fontSize === 'large' ? '15.5px · 편안한 읽기' : '14px · 균형 기본값'}</span>
            </div>
            <div class="segmented-control" role="group" aria-label="글자 크기 선택">
              ${segBtn('fontSize', 'small', '작게 (13px)', prefs.fontSize)}
              ${segBtn('fontSize', 'medium', '기본 (14px)', prefs.fontSize)}
              ${segBtn('fontSize', 'large', '크게 (15.5px)', prefs.fontSize)}
            </div>
          </div>

          <div class="theme-control-block">
            <div class="theme-control-head">
              <strong>목록 밀도</strong>
              <span class="small muted">${prefs.density === 'compact' ? '한 화면에 더 많은 항목 표시' : prefs.density === 'comfortable' ? '넓은 여백과 편안한 클릭 영역' : '균형 잡힌 기본 간격'}</span>
            </div>
            <div class="segmented-control" role="group" aria-label="목록 밀도 선택">
              ${segBtn('density', 'compact', '조밀하게', prefs.density)}
              ${segBtn('density', 'normal', '기본', prefs.density)}
              ${segBtn('density', 'comfortable', '여유롭게', prefs.density)}
            </div>
          </div>

          <div class="theme-control-block">
            <div class="theme-control-head">
              <strong>모서리 스타일</strong>
              <span class="small muted">카드·버튼·입력창 둥글기</span>
            </div>
            <div class="segmented-control" role="group" aria-label="모서리 스타일 선택">
              ${segBtn('radius', 'sharp', '각지게', prefs.radius)}
              ${segBtn('radius', 'rounded', '부드럽게', prefs.radius)}
              ${segBtn('radius', 'pill', '둥글게', prefs.radius)}
            </div>
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">AMBIENT BACKGROUND</span>
              <h2>배경 분위기 효과</h2>
            </div>
            <span class="pill">${esc(AMBIENT_OPTIONS.find(a => a.id === prefs.ambientEffect)?.label || '없음')}</span>
          </div>
          <p class="small muted">작업에 방해되지 않는 은은한 배경 질감이나 파티클을 선택할 수 있습니다. 눈 효과는 OS 동작 줄이기 설정을 존중합니다.</p>
          <div class="theme-ambient-grid" role="radiogroup" aria-label="배경 분위기 효과 선택">
            ${AMBIENT_OPTIONS.map(opt => `<button type="button" class="theme-ambient-card${prefs.ambientEffect === opt.id ? ' active' : ''}" data-ambient-opt="${esc(opt.id)}" role="radio" aria-checked="${prefs.ambientEffect === opt.id}">
              <span class="theme-ambient-icon" aria-hidden="true">${esc(opt.icon)}</span>
              <strong>${esc(opt.label)}</strong>
              <small>${esc(opt.desc)}</small>
            </button>`).join('')}
          </div>
        </section>

        <section class="panel settings-card">
          <div class="card-head">
            <div>
              <span class="card-kicker">LIVE PREVIEW</span>
              <h2>컴포넌트 실시간 미리보기</h2>
            </div>
            <span class="pill">백업 · 동기화 자동 포함</span>
          </div>
          <div class="theme-live-preview" aria-label="현재 테마 미리보기">
            <div class="tlp-toolbar">
              <button type="button" class="primary" tabindex="-1">선택한 탭 3개 열기 ↗</button>
              <button type="button" tabindex="-1">폴더 이동</button>
              <span class="category-badge">💻 개발</span>
              <span class="pill">미리보기</span>
            </div>
            <div class="tlp-list">
              <div class="tlp-row is-selected">
                <span class="tlp-check" aria-hidden="true">✓</span>
                <div class="tlp-copy">
                  <strong>URL 서랍 — 로컬-퍼스트 탭 워크스페이스</strong>
                  <small>github.com/m2m0ryc1oud131/url-drawer · 방금 저장</small>
                </div>
                <span class="tlp-tag">열려 있음</span>
              </div>
              <div class="tlp-row">
                <span class="tlp-check empty" aria-hidden="true"></span>
                <div class="tlp-copy">
                  <strong>디자인 시스템 토큰 &amp; 다크 모드 가이드</strong>
                  <small>m3.material.io · 메모 포함</small>
                </div>
              </div>
            </div>
          </div>
          <p class="small muted" style="margin:10px 0 0">설정한 테마는 9대 영역 종합 백업·클라우드 폴더 동기화·PC 이전 패키지에 자동으로 함께 포함됩니다.</p>
        </section>
      </div>
    </div>`;

    const updatePrefs = async (patch, message) => {
      prefs = await writeThemePrefs(patch);
      applyNow();
      paint();
      if (message) toast(message);
    };

    for (const btn of container.querySelectorAll('[data-theme-group]')) {
      btn.onclick = () => {
        const group = btn.dataset.themeGroup;
        const value = btn.dataset.themeValue;
        updatePrefs({ [group]: value }).catch(err => toast(err.message, true));
      };
    }

    for (const card of container.querySelectorAll('[data-preset]')) {
      card.onclick = () => {
        const preset = card.dataset.preset;
        const found = presetById(preset);
        updatePrefs({ preset, customAccent: '' }, `[${found.name}] 테마를 적용했습니다.`).catch(err => toast(err.message, true));
      };
    }

    for (const card of container.querySelectorAll('[data-ambient-opt]')) {
      card.onclick = () => {
        const ambientEffect = card.dataset.ambientOpt;
        const label = AMBIENT_OPTIONS.find(a => a.id === ambientEffect)?.label || '없음';
        updatePrefs({ ambientEffect }, `배경 효과를 [${label}]으로 변경했습니다.`).catch(err => toast(err.message, true));
      };
    }

    for (const btn of container.querySelectorAll('[data-season-mode]')) {
      btn.onclick = async () => {
        const nextMode = btn.dataset.seasonMode;
        try {
          await writeSeasonThemeMode(nextMode);
          seasonMode = nextMode;
          applyNow();
          paint();
          const labels = {
            auto: '크리스마스 시즌 테마를 자동(12/24~25, 26일 복구)으로 설정했습니다.',
            christmas: '크리스마스 시즌 테마 미리보기를 켰습니다.',
            off: '크리스마스 시즌 테마를 끄고 상시 테마를 적용했습니다.',
          };
          toast(labels[nextMode] || '시즌 테마 설정을 저장했습니다.');
        } catch (err) {
          toast(err.message, true);
        }
      };
    }

    const colorInput = $('#theme-accent-color', container);
    const hexInput = $('#theme-accent-hex', container);
    const swatchPreview = $('.theme-color-swatch', container);

    colorInput?.addEventListener('input', () => {
      const hex = normalizeHexColor(colorInput.value);
      if (!hex) return;
      if (hexInput) hexInput.value = hex;
      if (swatchPreview) swatchPreview.style.background = hex;
      // Live instant preview while dragging the color wheel!
      applyThemeToDocument({ ...prefs, customAccent: hex }, {
        seasonTheme: isHolidayActive() ? 'christmas' : '',
        systemPrefersDark: Boolean(darkQuery?.matches),
      });
    });

    colorInput?.addEventListener('change', () => {
      const hex = normalizeHexColor(colorInput.value);
      if (hex) updatePrefs({ customAccent: hex }, `커스텀 강조색(${hex.toUpperCase()})을 적용했습니다.`).catch(err => toast(err.message, true));
    });

    const commitHexInput = () => {
      const raw = hexInput?.value?.trim() || '';
      const hex = normalizeHexColor(raw.startsWith('#') ? raw : `#${raw}`);
      if (!hex) {
        toast('올바른 HEX 색상 코드(예: #1a65d6)를 입력하세요.', true);
        return;
      }
      updatePrefs({ customAccent: hex }, `커스텀 강조색(${hex.toUpperCase()})을 적용했습니다.`).catch(err => toast(err.message, true));
    };

    $('#theme-accent-apply', container)?.addEventListener('click', commitHexInput);
    hexInput?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitHexInput();
      }
    });

    $('#theme-accent-clear', container)?.addEventListener('click', () => {
      updatePrefs({ customAccent: '' }, '선택한 프리셋의 기본 강조색으로 되돌렸습니다.').catch(err => toast(err.message, true));
    });

    for (const dot of container.querySelectorAll('[data-quick-accent]')) {
      dot.onclick = () => {
        const hex = dot.dataset.quickAccent;
        updatePrefs({ customAccent: hex }, `커스텀 강조색(${hex.toUpperCase()})을 적용했습니다.`).catch(err => toast(err.message, true));
      };
    }

    $('#theme-reset-all', container)?.addEventListener('click', async () => {
      try {
        prefs = await resetThemePrefs();
        await writeSeasonThemeMode('auto');
        seasonMode = 'auto';
        applyNow();
        paint();
        toast('모든 테마 설정을 기본값으로 초기화했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  };

  paint();
}
