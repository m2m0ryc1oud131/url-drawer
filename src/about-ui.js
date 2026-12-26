/**
 * @fileoverview About / Program Info view module.
 * Presents version metadata first, followed by developer profile,
 * legal/privacy policies, community channels, voluntary sponsorship,
 * recent changelog, and keyboard/mouse shortcut reference.
 */

import { $, copyToClipboard, esc } from './ui.js';

const REPO_URL = 'https://github.com/m2m0ryc1oud131/url-drawer';
const DISCORD_URL = 'https://discord.gg/WveRBwKKDt';
const COFFEE_URL = 'https://buymeacoffee.com/m2m0ryc1oud';

const SHORTCUT_ITEMS = [
  ['범위 다중 선택 / 개별 다중 선택', ['Shift + 좌클릭', 'Ctrl + 좌클릭']],
  ['드래그 박스 영역 선택', ['빈 공간 드래그']],
  ['폴더 · 휴지통 · 보안 폴더로 이동', ['⋮⋮ 드래그 → 사이드바']],
  ['현재 목록 전체 선택 / 선택 해제', ['Ctrl + A', 'Esc', '빈 공간 클릭']],
  ['목록 위 · 아래 이동 (Shift 범위 확장)', ['↑', '↓']],
  ['포커스 항목 선택 토글 / 맨 위 · 아래', ['Space', 'Home', 'End']],
  ['선택한 링크 · 폴더 이름 바꾸기', ['F2']],
  ['선택한 항목 휴지통으로 이동', ['Delete']],
  ['선택한 링크 URL 복사 / 새 탭 열기', ['Ctrl + C', 'Ctrl + Enter']],
  ['검색창 즉시 이동 / 단축키 오버레이', ['/', '?']],
  ['직전 작업 되돌리기', ['Ctrl + Z']],
];

/**
 * Renders the dedicated About / Program Info screen in clear software-standard order:
 * 1) Version & build info → 2) Developer info → 3) Policies & terms →
 * 4) Community & official links → 5) Voluntary sponsorship,
 * paired with release notes and shortcut guide in the secondary column.
 *
 * @param {HTMLElement} container
 */
export function renderAboutView(container) {
  const manifest = chrome.runtime.getManifest();
  const hasDrive = Boolean(manifest.oauth2);
  const buildLabel = hasDrive ? 'Drive 백업 포함 빌드' : '로컬 전용 빌드';
  const versionSummary = `URL 서랍 v${manifest.version} (Manifest V3 · ${buildLabel} · GPL-3.0-only)`;

  container.innerHTML = `<div class="about-layout">
    <div class="settings-col">
      <section class="panel settings-card about-version-card">
        <div class="about-version-hero">
          <div class="about-app-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M3 4h18v7H3zM3 13h18v7H3zM10 7.5h4M10 16.5h4"/></svg>
          </div>
          <div class="about-version-copy">
            <span class="card-kicker">VERSION &amp; BUILD</span>
            <div class="about-version-title">
              <h2>URL 서랍</h2>
              <span class="version-badge">v${esc(manifest.version)}</span>
            </div>
            <p class="small muted">URL·메모·탭 복원과 로컬 아카이브 서랍</p>
          </div>
          <button type="button" id="copy-version-info" class="about-copy-btn">버전 정보 복사</button>
        </div>

        <div class="about-meta-grid">
          <div class="about-meta-tile">
            <span>현재 버전</span>
            <strong>v${esc(manifest.version)}</strong>
          </div>
          <div class="about-meta-tile">
            <span>빌드 구성</span>
            <strong>${esc(buildLabel)}</strong>
          </div>
          <div class="about-meta-tile">
            <span>런타임 규격</span>
            <strong>Manifest V3 · Zero Deps</strong>
          </div>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">DEVELOPER</span>
            <h2>개발자 정보</h2>
          </div>
          <span class="pill">1인 독립 개발</span>
        </div>
        <div class="about-dev-row">
          <div class="about-dev-avatar" aria-hidden="true">M</div>
          <div class="about-dev-copy">
            <strong>m2m0ryc1oud</strong>
            <span class="small muted">URL 서랍 설계 · 개발 · 단독 유지보수</span>
          </div>
        </div>
        <p class="small muted about-dev-desc">개발자 서버로 사용자 자료를 전송하지 않는 로컬-퍼스트(Local-First) 철학으로 만들고 있습니다. 광고, 추적 SDK, 외부 런타임 라이브러리 없이 브라우저와 사용자의 로컬 폴더에만 투명하게 데이터를 보관합니다.</p>
        <div class="about-chips">
          <span class="about-chip">로컬-퍼스트</span>
          <span class="about-chip">서버 전송 없음</span>
          <span class="about-chip">광고 · 트래커 없음</span>
          <span class="about-chip">소스 투명 공개</span>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">TERMS &amp; POLICIES</span>
            <h2>약관 · 라이선스 · 개인정보</h2>
          </div>
        </div>
        <div class="about-legal-list">
          <div class="about-legal-row">
            <div>
              <strong>개인정보처리방침</strong>
              <p class="small muted">데이터 보관 위치, 권한 사용 범위 및 삭제 안내</p>
            </div>
            <div class="about-legal-actions">
              <a class="button-link" href="privacy.html" target="_blank" rel="noopener noreferrer">내장 안내</a>
              <a class="button-link" href="${REPO_URL}/blob/main/PRIVACY.md" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">웹 전문 ↗</a>
            </div>
          </div>

          <div class="about-legal-row">
            <div>
              <strong>오픈소스 라이선스 (GNU GPL-3.0-only)</strong>
              <p class="small muted">누구나 코드를 검증할 수 있으며 라이선스 조건에 따라 보호됩니다</p>
            </div>
            <a class="button-link" href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">전문 보기 ↗</a>
          </div>

          <div class="about-legal-row">
            <div>
              <strong>이용 및 기여 정책</strong>
              <p class="small muted">버그 제보·아이디어는 환영하며 코드는 메인테이너가 직접 관리합니다</p>
            </div>
            <a class="button-link" href="${REPO_URL}/blob/main/CONTRIBUTING.md" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">정책 보기 ↗</a>
          </div>

          <div class="about-legal-row">
            <div>
              <strong>보안 정책 및 취약점 제보</strong>
              <p class="small muted">보안 이슈는 GitHub 비공개 취약점 신고 채널로 안전하게 접수합니다</p>
            </div>
            <a class="button-link" href="${REPO_URL}/blob/main/SECURITY.md" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">보안 안내 ↗</a>
          </div>
        </div>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">COMMUNITY &amp; LINKS</span>
            <h2>공식 채널 · 커뮤니티</h2>
          </div>
        </div>
        <div class="about-channel-grid">
          <a class="about-channel-card" href="${DISCORD_URL}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            <span class="channel-icon" aria-hidden="true">💬</span>
            <span class="channel-body">
              <strong>Discord 커뮤니티</strong>
              <small>버그 제보 · 기능 아이디어 · 사용 문의</small>
            </span>
            <span class="channel-arrow" aria-hidden="true">↗</span>
          </a>

          <a class="about-channel-card" href="${REPO_URL}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            <span class="channel-icon" aria-hidden="true">📦</span>
            <span class="channel-body">
              <strong>GitHub 오픈소스</strong>
              <small>전체 소스 코드 · 보안 스캔 · 릴리스</small>
            </span>
            <span class="channel-arrow" aria-hidden="true">↗</span>
          </a>

          <a class="about-channel-card" href="${REPO_URL}/blob/main/ARCHITECTURE.md" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            <span class="channel-icon" aria-hidden="true">🧭</span>
            <span class="channel-body">
              <strong>아키텍처 문서</strong>
              <small>모듈 구조 · 보안 경계 · 데이터 흐름</small>
            </span>
            <span class="channel-arrow" aria-hidden="true">↗</span>
          </a>

          <a class="about-channel-card" href="${REPO_URL}/blob/main/CHANGELOG.md" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
            <span class="channel-icon" aria-hidden="true">📝</span>
            <span class="channel-body">
              <strong>전체 변경 이력</strong>
              <small>버전별 업데이트 기록 아카이브</small>
            </span>
            <span class="channel-arrow" aria-hidden="true">↗</span>
          </a>
        </div>
      </section>

      <section class="panel settings-card support-panel">
        <div class="support-card">
          <div class="support-head">
            <span class="support-badge" aria-hidden="true">☕</span>
            <div>
              <span class="card-kicker">SUPPORT THE DEVELOPER</span>
              <h3>개발자에게 커피 한 잔 보내기</h3>
            </div>
          </div>
          <p>URL 서랍이 작업에 도움이 되셨다면 Buy Me a Coffee를 통해 자율적으로 응원해 주실 수 있습니다. 후원은 100% 선택 사항이며, 후원 여부와 관계없이 모든 기능은 동일하게 제공됩니다.</p>
          <div class="support-footer">
            <a class="support-cta" href="${COFFEE_URL}" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">커피 한 잔 후원하기 ↗</a>
            <span class="small muted">새 탭으로 이동 · 서랍 데이터 미전달</span>
          </div>
        </div>
      </section>
    </div>

    <div class="settings-col">
      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">RELEASE NOTES</span>
            <h2>최근 업데이트 내역</h2>
          </div>
          <span class="pill">v${esc(manifest.version)}</span>
        </div>
        <ul class="release-list small muted">
          <li><strong>전용 언어(Language) 탭 &amp; 영문 전체 지원 (v2.2.0)</strong>: 한국어 · English 실시간 무새로고침 전환, 브라우저 언어 자동 감지, 전용 언어 탭, 팝업·관리 화면·대화상자·우클릭 메뉴·날짜 형식 영문 전면 지원 및 9대 백업·동기화 언어 설정 보존을 추가했습니다.</li>
          <li><strong>전용 테마 스튜디오 탭 &amp; 용어 일관성 개선 (v2.1.0)</strong>: 라이트·다크 수동 전환, 8종 상시 컬러 프리셋, 자동 명암비 보정 커스텀 강조색, 글자 크기·목록 밀도·모서리 스타일, 배경 분위기 효과와 크리스마스 시즌 테마를 실시간 적용하고 9대 백업에 보존하며, 팝업·관리 화면 전반의 저장 범위(현재 창·전체 창)와 탭 묶음 관리·열기 용어를 일관되게 통일했습니다.</li>
          <li><strong>Windows 탐색기 스타일 클릭 선택 해제 (v2.0.1)</strong>: 드래그 박스나 다중 선택 후 화면 빈 공간·패널 여백을 클릭하거나 다른 묶음·링크를 일반 클릭하면 선택이 즉시 해제됩니다.</li>
          <li><strong>보안 폴더 &amp; AES-256-GCM 9대 영역 종합 백업·동기화</strong>: 비밀번호 잠금 보안 폴더와 PBKDF2-SHA-256(600,000회) 암호화 백업·클라우드 폴더 동기화(오프라인 보관 페이지 포함)·PC 이전 패키지를 지원합니다. (비밀번호 길이 제한 없음)</li>
          <li><strong>전문 탭 5종 분리</strong>: <strong>백업</strong> · <strong>동기화</strong> · <strong>마이그레이션</strong> · <strong>권한 관리</strong> · <strong>데이터 파쇄</strong>로 역할을 완전히 분리했습니다.</li>
          <li><strong>링크 서랍 통합 · 카테고리 · 묶음 보기</strong>: 일반 링크·즐겨찾기·북마크를 한곳에 통합하고, 카테고리 필터와 폴더·사이트·카테고리 묶음 보기를 제공합니다.</li>
          <li><strong>여백·경계면 드래그 선택 &amp; Ctrl 없는 다중 선택</strong>: 화면 빈 공간·경계면 드래그 박스 선택, 탭 묶음 클릭 다중 선택, 다중 순서 이동, 사이드바 드래그 앤 드롭을 지원합니다.</li>
          <li><strong>Material 3 UI 정돈 &amp; 통합 휴지통</strong>: 단일 스크롤바·1줄 필터 바·구글 독스형 제목·세그먼트 도구 막대로 개편하고, 링크·묶음·폴더·복구본을 통합 휴지통에서 원클릭 복원할 수 있습니다.</li>
        </ul>
      </section>

      <section class="panel settings-card">
        <div class="card-head">
          <div>
            <span class="card-kicker">SHORTCUTS</span>
            <h2>키보드 · 마우스 단축키 안내</h2>
          </div>
        </div>
        <div class="shortcut-list">
          ${SHORTCUT_ITEMS.map(([label, keys]) => `<div class="shortcut-row">
            <span>${esc(label)}</span>
            <span class="shortcut-kbd">${keys.map(k => `<kbd>${esc(k)}</kbd>`).join('')}</span>
          </div>`).join('')}
        </div>
      </section>
    </div>
  </div>`;

  $('#copy-version-info', container)?.addEventListener('click', () => {
    copyToClipboard(versionSummary, `버전 정보를 복사했습니다: v${manifest.version}`).catch(() => {});
  });
}
