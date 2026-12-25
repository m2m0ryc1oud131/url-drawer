# URL 서랍 아키텍처 (Architecture)

URL 서랍은 **외부 런타임 의존성 0개(Zero Runtime Dependencies)**, **로컬 우선(Local-First)**, **명시적 보안 경계**를 목표로 설계된 Chrome Manifest V3 확장 프로그램입니다.

---

## 1. 전체 계층 구조

```text
┌─────────────────────────────────────────────────────────────────┐
│ Extension UI Pages (strict MV3 CSP: script-src 'self')          │
│  ├─ popup.html / popup.js / popup-tabs.js  (빠른 저장·열린 탭)   │
│  ├─ manager.html / manager.js              (링크 서랍·탭 묶음·스마트 입력)│
│  │   ├─ settings-ui.js      (외관·시즌 테마·시작 동작·우클릭 메뉴)        │
│  │   ├─ backup-ui.js        (AES-256 암호화 백업·복원·로컬 예약)          │
│  │   ├─ sync-hub-ui.js      (클라우드 폴더 암호화 동기화·Drive·중복 정리) │
│  │   ├─ migration-hub-ui.js (암호화 PC 이전·북마크·아카이브 이동)         │
│  │   ├─ permissions-ui.js   (브라우저 선택 권한·로컬 폴더 핸들 관리)      │
│  │   ├─ shred-ui.js         (2-Pass 논리적 파일 파쇄·DB 초기화)          │
│  │   ├─ about-ui.js         (버전·개발자·약관·커뮤니티·후원·단축키)       │
│  │   ├─ archive-ui.js / archive-library-ui.js (페이지 보관)               │
│  │   └─ season-theme.js     (날짜 자동 전환·자정 복구·접근성 눈)          │
│  └─ archive-viewer.html / archive-viewer.js (오프라인 샌드박스)   │
├─────────────────────────────────────────────────────────────────┤
│ Message Passing Boundary (sender.id + sender.url origin 검증)   │
├─────────────────────────────────────────────────────────────────┤
│ Service Worker (background.js — type: module)                   │
│  ├─ core.js / listing.js / page-cache.js (스키마·URL 정규화)     │
│  ├─ database.js / protect-store.js       (IndexedDB 트랜잭션)    │
│  ├─ data-protect.js / migration.js       (SHA-256 무결성 봉인)   │
│  ├─ drive.js / drive-sync.js             (선택형 추가 동기화)    │
│  └─ private-drawer-bridge.js             (시크릿/일반 프로필 격리)│
└─────────────────────────────────────────────────────────────────┘
         │                                     │
         ▼                                     ▼
  IndexedDB & chrome.storage.local     File System Access API
  (브라우저 프로필 내부 저장)            (사용자 승인 로컬 폴더)
```

---

## 2. 핵심 모듈별 책임

| 영역 | 주요 파일 | 책임 |
| :--- | :--- | :--- |
| **도메인·검증** | `core.js`, `folder-merge.js`, `group-edit.js`, `diagnostics.js` | URL 스키마 검증(`http:`/`https:` 전용), 입력 길이·용량 상한, 폴더 트리 병합, 진단 메시지 민감 경로 마스킹 |
| **암호화·파쇄·보안폴더** | `crypto-vault.js`, `secret-vault.js`, `secret-vault-ui.js`, `cloud-folder-sync.js`, `full-snapshot.js`, `archive-sync.js`, `shred-ui.js` | AES-256-GCM + PBKDF2-SHA-256(600K) + HKDF 청크 바이너리(`UDV1`) 인증 암호화 볼트, 9대 영역 종합 백업·복원·오프라인 아카이브 증분 암호화 동기화·단일 `.zip` 패키지, 비밀번호 잠금 보안 폴더, 로컬 백업 2-Pass 논리적 파쇄 |
| **카테고리·탐색기 UX** | `categories.js`, `marquee-select.js`, `manager.js` | 기본/커스텀 카테고리 관리·로컬 자동 추천, 마우스 러버밴드 드래그 선택, Shift/Ctrl 범위 선택, 사이드바 폴더·휴지통·보안 폴더 드래그 앤 드롭 |
| **저장소·무결성** | `database.js`, `data-protect.js`, `protect-store.js`, `local-backup.js`, `migration.js` | IndexedDB 원자적 트랜잭션, 통합 링크 인덱스(`all-links`), 통합 휴지통(폴더·복구본 포함), 백업 SHA-256 검증, 대량 작업 Undo 스택 |
| **오프라인 아카이브** | `archive.js`, `archive-css.js`, `archive-dom.js`, `archive-library.js`, `archive-vault.js`, `archive-viewer.js`, `directory-writer.js`, `zip.js` | DOM/CSS/미디어 수집, 동일 HTTPS 출처 자격 증명 제한, 파일 용량 상한 강제, PBKDF2+AES-GCM 비밀번호 보관함, 스크립트 제거 샌드박스 뷰어 |
| **UI·테마** | `ui.js`, `season-theme.js`, `settings-ui.js`, `backup-ui.js`, `about-ui.js`, `manager.js`, `popup.js` | 화면별 분리된 UI 모듈, 자정 자동 복구 시즌 테마, Windows 스타일 키보드 단축키 및 마우스 전용 조작 |
| **선택형 Drive** | `drive.js`, `drive-sync.js`, `drive-ui.js`, `sync-ui.js` | `drive.file` 최소 범위 API 클라이언트, 계정 변경 감지(권한 ID 해시), 추가형(append-only) 충돌 사본 생성, 수동 중복 검사 |
| **패키징** | `scripts/build.mjs`, `scripts/files.json`, `scripts/zip-store.mjs` | 파일 허용 목록(allowlist) 기반 ZIP 생성, 개발/개인 정보 패턴 차단, OAuth 클라이언트 ID 환경 분리 |

---

## 3. 보안 경계 및 방어 설계

1. **확장 내부 메시지 출처 검증 (`src/background.js`)**: `chrome.runtime.onMessage` 수신 시 `sender.id === chrome.runtime.id`와 `sender.url`의 확장 출처를 검사해 외부 페이지나 타 확장의 호출을 차단합니다.
2. **오프라인 보관본 XSS 차단 (`src/archive-viewer.js`)**: 보관 HTML에서 `<script>`, `<iframe>`, 인라인 `on*` 이벤트, 외부 링크를 제거하고 `default-src 'none'; img-src blob: data:; ...` 메타 CSP를 주입한 `srcdoc` 프레임으로 격리 렌더링합니다.
3. **아카이브 리소스 자격 증명 제한 (`src/archive.js`, `src/image-capture.js`)**: `archiveRequestCredentials()`가 원본 페이지와 동일한 `https:` 출처에만 `credentials: 'include'`를 허용하고 외부 CDN·HTTP 요청은 `omit` + `referrerPolicy: 'no-referrer'`로 제한합니다.
4. **백업 무결성 및 용량 상한 (`src/data-protect.js`, `src/directory-writer.js`)**: 모든 백업 JSON은 SHA-256 다이제스트를 검증하며, 아카이브·Drive 파일은 스트리밍 바이트 상한 초과 시 즉시 중단합니다.
5. **빌드 허용 목록 (`scripts/build.mjs`, `scripts/files.json`)**: 명시적으로 등록된 파일과 `LICENSE`만 패키징하며, 개발용 OAuth ID나 개인 경로 패턴이 포함되면 빌드를 실패 처리합니다.

---

## 4. 품질 및 자동 검증

- **단위 테스트 (`npm test`)**: Node.js 24 내장 `node:test` 기반(외부 테스트 프레임워크 무의존). URL 검증, 아카이브 자격 증명 정책, 디렉터리 용량 상한, 백업 무결성, 동기화 충돌 처리, 시즌 테마 자동 복구 등 검증.
- **CI 자동 보안 스캔 (`.github/workflows/security-scan.yml`)**: `main` 푸시 및 매주 월요일마다 단위 테스트 + 로컬 빌드 + **CodeQL** + **Gitleaks** + **Semgrep** + **Dependabot** 자동 점검.
